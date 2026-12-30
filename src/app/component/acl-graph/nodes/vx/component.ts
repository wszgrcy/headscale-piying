import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { XYNode } from '../../../xyflow/types';
import type { VirtualData } from '../../graph';

/** Virtual node (internet / host with no matching device, etc.): dashed-border placeholder */
@Component({
  selector: 'acl-vx-node',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './component.html',
  styleUrl: './component.css',
})
export class AclVxNode {
  readonly node = input.required<XYNode>();

  protected readonly d = computed(() => this.node().data as VirtualData);
}
