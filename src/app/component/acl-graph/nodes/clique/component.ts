import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { XYNode } from '../../../xyflow/types';
import type { CliqueData } from '../../graph';

/**
 * Equivalence clique node: x mutually reachable devices (e.g. * -> *:*) merged into one node,
 * external edges are remapped onto it. Member list is collapsible (like alias cards, expansion state kept by the outer component per node id).
 * Right-click can copy the member list / focus.
 */
@Component({
  selector: 'acl-clique-node',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="w-48 rounded-lg border-2 border-dashed border-primary/60 bg-primary/5 px-3 py-2 shadow-md"
      [class.opacity-40]="d().inactive"
      [title]="tip()"
      (dblclick)="$event.stopPropagation()"
    >
      <div class="flex items-center gap-1.5">
        <span class="badge badge-primary badge-sm">🔁</span>
      </div>
      @if (d().caps.length) {
        <div class="mt-1 flex flex-wrap gap-1">
          @for (c of d().caps; track c) {
            <span class="badge badge-secondary badge-xs font-mono" [attr.data-cap]="c">{{ c }}</span>
          }
        </div>
      }
      <div
        class="mt-1 cursor-pointer text-xs opacity-60 hover:opacity-100"
        (pointerdown)="$event.stopPropagation()"
        (click)="$event.stopPropagation(); toggleExpand.emit(node().id)"
      >
         {{ d().count }} devices {{ expanded()[node().id] ? '🔼' : '🔽' }}
      </div>
      @if (expanded()[node().id]) {
        <ul
          class="mt-1 max-h-28 overflow-auto rounded bg-base-200/60 px-1.5 py-1 leading-5 text-xs"
          (wheel)="$event.stopPropagation()"
          [title]="tip()"
        >
          @for (dev of d().members; track dev) {
            <li class="truncate font-mono">{{ dev }}</li>
          }
        </ul>
      }
    </div>
  `,
})
export class AclCliqueNode {
  readonly node = input.required<XYNode>();
  /** Map of node ids whose device list is expanded (kept by outer component, survives graph rebuilds) */
  readonly expanded = input<Record<string, boolean>>({});
  readonly toggleExpand = output<string>();

  protected readonly d = computed(() => this.node().data as CliqueData);
  protected readonly tip = computed(
    () => `${this.d().members.join('\n')}${this.d().chips.length ? '\n🎯 hit: ' + this.d().chips.join(', ') : ''}`,
  );
}
