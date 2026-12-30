import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Position, dimensionChange } from '@xyflow/system';
import { XyFlow, XyNodeTpl } from './xy-flow';
import type { XYEdge, XYNode } from './types';

// jsdom has no ResizeObserver; the flow only uses it for DOM measurement, tests drive
// dimension changes through the store instead (same channel as production).
(globalThis as Record<string, unknown>)['ResizeObserver'] ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
};

@Component({
  standalone: true,
  imports: [XyFlow, XyNodeTpl],
  template: `
    <xy-flow
      [defaultNodes]="nodes()"
      [defaultEdges]="edges()"
      [nodes]="controlled ? nodes() : undefined"
      (nodesChange)="nodeChanges.push($event)"
      (edgesChange)="edgeChanges.push($event)"
      (nodeClick)="clicked = $event.id"
      (paneContextMenu)="paneCtx = $event"
    >
      <ng-template xyNodeTpl="box" let-n>
        <span class="lbl">{{ n.id }}</span>
      </ng-template>
    </xy-flow>
  `,
})
class Host {
  controlled = false;
  // declared handles keep edge rendering possible even where jsdom cannot measure DOM
  private readonly hs = [
    { id: 'out', type: 'source' as const, position: Position.Right, x: 0, y: 0 },
    { id: 'in', type: 'target' as const, position: Position.Left, x: 0, y: 0 },
  ];
  nodes = signal<XYNode[]>([
    { id: 'a', type: 'box', position: { x: 10, y: 20 }, data: {}, handles: this.hs },
    { id: 'b', type: 'box', position: { x: 300, y: 40 }, data: {}, handles: this.hs },
  ]);
  edges = signal<XYEdge[]>([{ id: 'e1', source: 'a', target: 'b' }]);
  nodeChanges: unknown[][] = [];
  edgeChanges: unknown[][] = [];
  clicked: string | null = null;
  paneCtx: unknown = null;
}

describe('XyFlow component', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;

  const el = (sel: string) => document.querySelector<HTMLElement>(sel);
  const nodeEl = (id: string) => document.querySelector<HTMLElement>(`[data-xy-node-id="${id}"]`);
  const flow = () => fixture.debugElement.children[0].componentInstance as XyFlow;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [Host] }).compileComponents();
    fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    await fixture.whenStable();
    host = fixture.componentInstance;
  });

  // ---------------- rendering from the store ----------------

  it('renders nodes from the store with positions on the node itself', () => {
    expect(nodeEl('a')).toBeTruthy();
    expect(nodeEl('a')!.style.left).toBe('10px');
    expect(nodeEl('a')!.style.top).toBe('20px');
    expect(nodeEl('a')!.textContent).toContain('a');
    expect(nodeEl('b')!.style.left).toBe('300px');
  });

  // ---------------- drag path: store.updateNodePositions -> DOM ----------------

  it('uncontrolled: position changes self-apply and re-render the node (XYDrag path)', () => {
    // XYDrag's updateNodePositions hook drives exactly this store call
    flow().store.updateNodePositions(new Map([['a', { position: { x: 55, y: 66 } }]]), true);
    fixture.detectChanges();
    expect(nodeEl('a')!.style.left).toBe('55px');
    expect(nodeEl('a')!.style.top).toBe('66px');
    expect(host.nodeChanges.at(-1)![0]).toMatchObject({ id: 'a', type: 'position', dragging: true });
  });

  it('controlled: emitted changes reach the host; if the host ignores them the node stays put', () => {
    host.controlled = true;
    fixture.detectChanges();
    flow().store.updateNodePositions(new Map([['a', { position: { x: 77, y: 77 } }]]), true);
    fixture.detectChanges();
    // host did not apply -> revert semantics, identical to controlled ReactFlow without apply
    expect(nodeEl('a')!.style.left).toBe('10px');
    expect(host.nodeChanges.at(-1)![0]).toMatchObject({ id: 'a', position: { x: 77, y: 77 } });
  });

  // ---------------- selection protocol ----------------

  it('clicking a node selects it through the change protocol and renders the selected class', () => {
    nodeEl('a')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    fixture.detectChanges();
    expect(nodeEl('a')!.classList.contains('xy-node--selected')).toBe(true);
    expect(host.clicked).toBe('a');
    // clicking the pane clears selection
    el('.xy-pane')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();
    expect(nodeEl('a')!.classList.contains('xy-node--selected')).toBe(false);
  });

  // ---------------- edges: select + Delete via the protocol ----------------

  /** jsdom never measures: feed dimensions through the store, exactly like ResizeObserver does in production */
  const measureAll = () => {
    flow().store.emitNodeChanges([
      dimensionChange('a', { width: 100, height: 40 }),
      dimensionChange('b', { width: 100, height: 40 }),
    ]);
    fixture.detectChanges();
  };

  it('edge click selects; Delete emits a remove change that deletes the edge (uncontrolled)', () => {
    measureAll();
    expect(document.querySelectorAll('path.xy-edge').length).toBe(1);
    document
      .querySelector('[data-xy-edge-id="e1"]')!
      .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    fixture.detectChanges();
    expect(document.querySelector('path.xy-edge')!.classList).toContain('xy-edge--selected');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' }));
    fixture.detectChanges();
    expect(host.edgeChanges.flat()).toContainEqual({ id: 'e1', type: 'remove' });
    expect(document.querySelectorAll('path.xy-edge').length).toBe(0);
  });

  // ---------------- context menu ----------------

  it('emits paneContextMenu with client coords on pane right-click', () => {
    el('.xy-pane')!.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 42, clientY: 24 }),
    );
    expect(host.paneCtx).toMatchObject({ x: 42, y: 24 });
  });

  // ---------------- fit guards (jsdom pane is 0-sized; must stay inert, not throw) ----------------

  it('fitView queues on a 0-size pane and resolves false instead of computing a bogus transform', async () => {
    await expect(flow().fitView()).resolves.toBe(false);
  });

  it('screenToFlow projects client coords through the viewport', () => {
    flow().store.viewport.set({ x: 20, y: 10, zoom: 2 });
    // jsdom pane rect is all-zero -> same as projecting pane-relative coords
    expect(flow().screenToFlow(120, 50)).toEqual({ x: 50, y: 20 });
  });
});
