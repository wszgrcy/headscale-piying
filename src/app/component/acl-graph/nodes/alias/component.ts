import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { XYNode } from '../../../xyflow/types';
import type { AliasData } from '../../graph';
import type { GraphPolicy } from '../../alias';
import { KIND_CLASS, KIND_LABEL } from '../../alias';

/**
 * Alias node: kind badge + alias + host IP hint + expandable device list.
 * Expansion state is kept by the outer component per node id (survives graph rebuilds); the component only emits toggle events.
 */
@Component({
  selector: 'acl-alias-node',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './component.html',
  styleUrl: './component.css',
})
export class AclAliasNode {
  readonly node = input.required<XYNode>();
  /** policy.hosts: show ip hint for host-type aliases */
  readonly hosts = input<GraphPolicy['hosts']>();
  /** Map of node ids whose device list is expanded (kept by the outer component) */
  readonly expanded = input<Record<string, boolean>>({});
  readonly toggleExpand = output<string>();

  protected readonly d = computed(() => this.node().data as AliasData);

  protected readonly kindLabel = computed(() => KIND_LABEL[this.d().aliasKind]);

  protected readonly cardClass = computed(() => {
    const d = this.d();
    return `w-44 rounded-lg border bg-base-100 px-3 py-2 shadow ${KIND_CLASS[d.aliasKind]} ${
      d.unused ? 'border-dashed opacity-70' : ''
    }`;
  });

  protected readonly deviceTitle = computed(() => this.d().devices.join(', '));

  protected readonly ipHint = computed(() => {
    const d = this.d();
    if (d.aliasKind === 'host') {
      const ip = this.hosts()?.[d.alias];
      return ip ? `➡️ ${ip}` : '';
    }
    return '';
  });
}
