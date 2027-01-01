import {
  ChangeDetectionStrategy,
  Component,
  HostBinding,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { OverlaySelect } from '../../../overlay-select/component';
import { ToastService } from '../../../../service/toast.service';
import type { XYNode } from '../../../xyflow/types';
import type { AliasData } from '../../graph';
import { KIND_CLASS, KIND_LABEL, isIpOrCidr, shortAlias } from '../../alias';

/**
 * Alias node: kind badge + alias + editable host ip + expandable device list.
 * The host ip is rendered only by the editable overlay-select (no read-only duplicate line).
 * Expansion state is local to the card (@for track n.id keeps the instance across graph rebuilds).
 * The host class xy-node--expanded lets the xyflow wrapper lift its z-index via :has(), so the
 * grown card is not covered by the card below.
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
  /** Add/remove suggestions for group members and tag owners, supplied by the outer component */
  readonly chipOptions = input<Record<'group' | 'tag', string[]>>(
    {} as Record<'group' | 'tag', string[]>,
  );
  /** Host ip suggestions (existing host ips + device cidrs) */
  readonly ipOptions = input<string[]>([]);
  /** Add a group member / tag owner (outer component writes groups[alias] / tagOwners[alias]) */
  readonly addChip = output<{ alias: string; chip: string }>();
  /** Remove a group member / tag owner */
  readonly removeChip = output<{ alias: string; chip: string }>();
  /** Change a host alias ip */
  readonly editIp = output<{ alias: string; ip: string }>();

  /** Device list open/closed, owned by this card */
  protected readonly expanded = signal(false);
  @HostBinding('class.xy-node--expanded')
  protected readonly expandedClass = () => this.expanded();

  protected toggle(): void {
    this.expanded.update((v) => !v);
  }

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
          ? $localize`:@@app.acl-graph.group-member-rule:⚠️ group members must be user@`
          : $localize`:@@app.acl-graph.tag-owner-rule:⚠️ tag owners must be user@ / group: / tag:`,
      );
    return ok;
  };

  protected readonly ipGuard = (ip: string): boolean => {
    if (!isIpOrCidr(ip)) {
      this.toast.add(
        $localize`:@@app.acl-graph.host-ip-invalid:⚠️ host ip must be an IPv4/IPv6 address or CIDR`,
      );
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
}
