import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { OverlaySelect } from '../../../overlay-select/component';
import { ToastService } from '../../../../service/toast.service';
import type { XYNode } from '../../../xyflow/types';
import type { RuleData } from '../../graph';
import { PROTO_OPTIONS } from '../../alias';

/**
 * Rule node: rule header (action) + protocol chip list.
 * Protocol add/remove only emits events; policy write-back is handled by the outer AclGraphFCC.
 */
@Component({
  selector: 'acl-rule-node',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OverlaySelect, FormsModule],
  templateUrl: './component.html',
  styleUrl: './component.css',
})
export class AclRuleNode {
  readonly node = input.required<XYNode>();
  /** Add protocol (selectable only when unconfigured): outer component writes to the group's leading entry */
  readonly addProto = output<{ index: number; proto: string }>();
  /** Remove protocol chip */
  readonly removeProto = output<{ index: number; proto: string }>();

  /** Selectable protocol names when no protocol is configured (custom protocol numbers go through freeText input) */
  readonly protoOptions = PROTO_OPTIONS;

  private readonly toast = inject(ToastService);

  protected readonly d = computed(() => this.node().data as RuleData);

  /** overlay-select acceptance gate: proto number must be 0-255 or a protocol name; commit goes through ngModelChange to addProto */
  protected readonly protoGuard = (p: string): boolean => {
    if (/^\d+$/.test(p) && +p > 255) {
      this.toast.add('⚠️ proto number must be 0-255, or use a protocol name (e.g. tcp)');
      return false;
    }
    return true;
  };
}
