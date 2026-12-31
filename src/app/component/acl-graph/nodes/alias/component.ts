import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { OverlaySelect } from '../../../overlay-select/component';
import { ToastService } from '../../../../service/toast.service';
import type { XYNode } from '../../../xyflow/types';
import type { AliasData } from '../../graph';
import type { GraphPolicy } from '../../alias';
import { KIND_CLASS, KIND_LABEL, isIpOrCidr, shortAlias } from '../../alias';

/**
 * Alias node: kind badge + alias + host IP hint + expandable device list.
 * Expansion state is kept by the outer component per node id (survives graph rebuilds); the component only emits toggle events.
 */
@Component({
  selector: 'acl-alias-node',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OverlaySelect, FormsModule],
  templateUrl: './component.html',
  styleUrl: './component.css',
})
export class AclAliasNode {
  readonly node = input.required<XYNode>();
  /** policy.hosts: show ip hint for host-type aliases */
  readonly hosts = input<GraphPolicy['hosts']>();
  /** Map of node ids whose device list is expanded (kept by the outer component) */
  readonly expanded = input<Record<string, boolean>>({});
  /** Add/remove suggestions for group members and tag owners, supplied by the outer component */
  readonly chipOptions = input<Record<'group' | 'tag', string[]>>({} as Record<'group' | 'tag', string[]>);
  /** Host ip suggestions (existing host ips + device cidrs) */
  readonly ipOptions = input<string[]>([]);
  readonly toggleExpand = output<string>();
  /** Add a group member / tag owner (outer component writes groups[alias] / tagOwners[alias]) */
  readonly addChip = output<{ alias: string; chip: string }>();
  /** Remove a group member / tag owner */
  readonly removeChip = output<{ alias: string; chip: string }>();
  /** Change a host alias ip */
  readonly editIp = output<{ alias: string; ip: string }>();

  private readonly toast = inject(ToastService);

  protected readonly d = computed(() => this.node().data as AliasData);

  /** Pick the suggestion list for the card's own kind */
  protected readonly chipOpts = computed(
    () => (this.chipOptions() as Record<string, string[]>)[this.d().aliasKind] ?? [],
  );

  /** Accept gates: group members are user@; tag owners user@/group:/tag:; host ip is ip/CIDR */
  protected readonly chipGuard = (chip: string): boolean => {
    const ok =
      this.d().aliasKind === 'group'
        ? /^[\w.-]+@$/.test(chip)
        : /^[\w.-]+@$/.test(chip) || chip.startsWith('group:') || chip.startsWith('tag:');
    if (!ok)
      this.toast.add(
        this.d().aliasKind === 'group'
          ? '⚠️ group members must be user@'
          : '⚠️ tag owners must be user@ / group: / tag:',
      );
    return ok;
  };

  protected readonly ipGuard = (ip: string): boolean => {
    if (!isIpOrCidr(ip)) {
      this.toast.add('⚠️ host ip must be an IPv4/IPv6 address or CIDR');
      return false;
    }
    return true;
  };

  protected readonly kindLabel = computed(() => KIND_LABEL[this.d().aliasKind]);

  protected readonly cardClass = computed(() => {
    const d = this.d();
    // user cards (only source: placed from the pane menu) always render solid; defined aliases that are
    // not referenced by any rule get the dashed treatment
    return `w-52 rounded-lg border bg-base-100 px-3 py-2 shadow ${KIND_CLASS[d.aliasKind]} ${
      d.unused && d.aliasKind !== 'user' ? 'border-dashed opacity-70' : ''
    }`;
  });

  protected readonly deviceTitle = computed(() => this.d().devices.join(', '));

  /** Kind badge already conveys tag:/group:/autogroup: prefix; strip it for display only (IP keeps its full text, the last-octet short form is edge-label only) */
  protected readonly disp = computed(() =>
    this.d().aliasKind === 'ip' ? this.d().alias : shortAlias(this.d().alias),
  );

  protected readonly ipHint = computed(() => {
    const d = this.d();
    if (d.aliasKind === 'host') {
      const ip = this.hosts()?.[d.alias];
      return ip ? `➡️ ${ip}` : '';
    }
    return '';
  });
}
