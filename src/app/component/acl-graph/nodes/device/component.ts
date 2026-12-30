import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { XYNode } from '../../../xyflow/types';
import type { DeviceData } from '../../graph';

/** Device node: name + user/tag badges + primary IP; other devices fade out when focused is non-null */
@Component({
  selector: 'acl-device-node',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './component.html',
  styleUrl: './component.css',
})
export class AclDeviceNode {
  readonly node = input.required<XYNode>();
  /** Currently focused node id (null = not focused) */
  readonly focused = input<string | null>(null);

  protected readonly d = computed(() => this.node().data as DeviceData);
}
