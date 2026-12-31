import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  Directive,
  ElementRef,
  HostListener,
  TemplateRef,
  computed,
  contentChildren,
  effect,
  inject,
  input,
  output,
  viewChild,
  viewChildren,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import {
  ConnectionMode,
  getBezierPath,
  getEdgePosition,
  initialConnection,
  isInputDOMNode,
  PanOnScrollMode,
  Position,
  XYDrag,
  XYHandle,
  XYPanZoom,
  type ConnectionInProgress,
  type CoordinateExtent,
  type HandleBounds,
  type InternalNodeBase,
  type PanZoomInstance,
  type XYDragInstance,
} from '@xyflow/system';
import { XyFlowStore } from './store';
import type {
  XYConnection,
  XYContextEvent,
  XYEdge,
  XYEdgeChange,
  XYFitViewOptions,
  XYHandleDef,
  XYNode,
  XYNodeChange,
} from './types';

interface EdgeGeom {
  id: string;
  d: string;
  label?: string;
  labelX: number;
  labelY: number;
  edge: XYEdge;
  selected: boolean;
}

/** Default handles rendered for nodes that do not declare `node.handles` (bounds come from DOM measurement). */
const DEFAULT_HANDLES: XYHandleDef[] = [
  { id: 'in', type: 'target', position: Position.Left, x: 0, y: 0 },
  { id: 'out', type: 'source', position: Position.Right, x: 0, y: 0 },
];

/**
 * Declare node templates by kind, projected into <xy-flow> (the Angular equivalent of react's `nodeTypes`):
 * <ng-template xyNodeTpl="rule" let-n>...</ng-template>
 */
@Directive({ selector: 'ng-template[xyNodeTpl]' })
export class XyNodeTpl {
  readonly xyNodeTpl = input.required<string>();
  readonly tpl = inject(TemplateRef<{ $implicit: XYNode }>);
}

/**
 * Angular adapter over @xyflow/system — mirrors the API surface of @xyflow/react / @xyflow/vue:
 *
 *   react prop / vue prop            angular here
 *   ─────────────────────────────────────────────────────────────────────────
 *   <ReactFlow nodes={...}>          [nodes]          controlled: store notifies, host applies
 *   defaultNodes={...}               [defaultNodes]   uncontrolled: store self-applies
 *   onNodesChange                    (nodesChange)    NodeChange[] protocol (same objects as system)
 *   onEdgesChange                    (edgesChange)
 *   onConnect                        (connect)
 *   isValidConnection                [isValidConnection]
 *   nodeTypes={{rule: Rule}}         <ng-template xyNodeTpl="rule">
 *   fitView={true} / fitView(opts)   [fitView] / fitView(opts) method
 *   nodesDraggable={false}           [nodesDraggable] / [readonlyMode] sugar
 *   onNodeClick / onPaneClick        (nodeClick) / (paneClick)
 *   onNodeContextMenu(event, node)   (nodeContextMenu) — XYContextEvent {x,y,node}
 *   onEdgeContextMenu / onPaneContextMenu  (edgeContextMenu) / (paneContextMenu)
 *   onNodeDragStop                   (nodeDragStop)
 *   useReactFlow() / useVueFlow()    inject(XyFlowStore) in any descendant of <xy-flow>,
 *                                    or viewChild(XyFlow).store from the host
 */
@Component({
  selector: 'xy-flow',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet],
  styleUrl: './xy-flow.css',
  templateUrl: './xy-flow.html',
  providers: [XyFlowStore],
})
export class XyFlow {
  /** Controlled: host owns the array and applies emitted changes (position lives on the node) */
  readonly nodes = input<XYNode[] | undefined>(undefined);
  readonly defaultNodes = input<XYNode[] | undefined>(undefined);
  readonly edges = input<XYEdge[] | undefined>(undefined);
  readonly defaultEdges = input<XYEdge[] | undefined>(undefined);
  /** Projected list of per-kind node templates (react: nodeTypes) */
  readonly nodeTpls = contentChildren(XyNodeTpl);

  readonly isValidConnection = input<(c: XYConnection) => boolean>(() => true);
  /** true or options — fits once (and only once) the graph is measured
   * (vue: fitViewOnInit prop; the imperative react `fitView()` equivalent is this.fitView()) */
  readonly fitViewOnInit = input<boolean | XYFitViewOptions>(false);
  readonly nodesDraggable = input(true);
  /** Read-only: hides handles, forbids connecting / deleting (selection + panning stay active) */
  readonly readonlyMode = input(false);
  readonly minZoom = input(0.15);
  readonly maxZoom = input(2.5);
  readonly connectionRadius = input(20);
  /** react: nodeExtent — clamps node positions; wired through the store into XYDrag/adopt */
  readonly nodeExtent = input<CoordinateExtent | undefined>(undefined);

  readonly nodesChange = output<XYNodeChange[]>();
  readonly edgesChange = output<XYEdgeChange[]>();
  readonly connect = output<XYConnection>();
  readonly nodeClick = output<XYNode>();
  readonly paneClick = output<void>();
  readonly nodeDragStop = output<XYNode>();
  readonly nodeContextMenu = output<XYContextEvent>();
  readonly edgeContextMenu = output<XYContextEvent>();
  readonly paneContextMenu = output<XYContextEvent>();

  /** The framework store — the single source of truth (useReactFlow/useVueFlow equivalent) */
  readonly store = inject(XyFlowStore);

  protected readonly viewportStyle = computed(() => {
    const { x, y, zoom } = this.store.viewport();
    return `translate(${x}px, ${y}px) scale(${zoom})`;
  });
  protected readonly isConnecting = computed(() => this.store.connection().inProgress);
  /** Internal nodes in render order. Reads store.nodes() directly as well: the direct signal
   * edge guarantees the view is marked dirty even though nodeLookup is a derived computed. */
  protected readonly renderNodes = computed<InternalNodeBase<XYNode>[]>(() => {
    this.store.nodes();
    return [...this.store.nodeLookup().values()].sort(
      (a, b) => (a.internals.z ?? 0) - (b.internals.z ?? 0),
    );
  });

  /** XYHandle's DOM contract requires data-id prefixed with flowId; must be unique per instance */
  private static seq = 0;
  protected readonly flowId = `xyf-${(XyFlow.seq += 1)}`;

  private readonly pane = viewChild.required<ElementRef<HTMLDivElement>>('pane');
  private panZoom?: PanZoomInstance;
  private ro?: ResizeObserver;
  private paneRo?: ResizeObserver;
  private readonly tracked = new WeakSet<Element>();
  private readonly drags = new Map<string, XYDragInstance>();
  private nodeEls = viewChildren<ElementRef<HTMLDivElement>>('nodeEl');
  /** auto-fit bookkeeping: fit once the graph is ready; retried when the pane (re)gains size */
  private fitPending: XYFitViewOptions | null = null;
  private fitDone = false;
  private userTouchedViewport = false;
  private connectFromHandle: HandleBounds | null = null;

  constructor() {
    // wire store emitters -> Angular outputs
    this.store.onNodesChange = (c) => this.nodesChange.emit(c);
    this.store.onEdgesChange = (c) => this.edgesChange.emit(c);

    effect(() => {
      this.store.nodeExtent = this.nodeExtent() ?? [
        [-Infinity, -Infinity],
        [Infinity, Infinity],
      ];
    });

    // --- controlled / uncontrolled sync (react: StoreUpdater / vue: useWatch) ---
    effect(() => {
      const n = this.defaultNodes();
      if (n !== undefined) {
        this.store.hasDefaultNodes = true;
        this.store.setNodes(n);
      }
    });
    effect(() => {
      const n = this.nodes();
      if (n !== undefined) {
        this.store.hasDefaultNodes = false;
        this.store.setNodes(n);
      }
    });
    effect(() => {
      const e = this.defaultEdges();
      if (e !== undefined) {
        this.store.hasDefaultEdges = true;
        this.store.setEdges(e);
      }
    });
    effect(() => {
      const e = this.edges();
      if (e !== undefined) {
        this.store.hasDefaultEdges = false;
        this.store.setEdges(e);
      }
    });
    effect(() => {
      this.store.minZoom = this.minZoom();
      this.store.maxZoom = this.maxZoom();
    });

    // --- auto fit: when fitView is requested and the graph is measured, fit exactly once ---
    effect(() => {
      const fv = this.fitViewOnInit();
      if (fv && !this.fitDone) {
        this.fitPending = typeof fv === 'object' ? fv : {};
        this.tryPendingFit();
      }
    });
    effect(() => {
      if (this.store.nodesInitialized()) this.tryPendingFit();
    });

    afterNextRender(() => {
      this.initPanZoom();
      // Tab switch / deferred layout: when the pane goes from 0 size to real size, finish pending fits
      this.paneRo = new ResizeObserver(() => this.syncDom());
      this.paneRo.observe(this.pane().nativeElement);
    });

    // After every render pass: observe new nodes, attach draggers, re-measure
    effect(() => {
      this.nodeEls();
      queueMicrotask(() => this.syncDom());
    });
  }

  // ---------------- public API ----------------

  /** Imperative fit; queues until nodes are measured / the pane has size (react: rfInstance.fitView) */
  fitView(options: XYFitViewOptions = {}): Promise<boolean> {
    this.fitPending = options;
    this.fitDone = false;
    return this.tryPendingFit();
  }

  /** Like fitView() but never tries immediately: the fit lands on the *next* measurement pass
   * (syncDom / nodesInitialized). Use when the node array changes in the same tick (mode switch):
   * trying right away would consume the request against the previous array's measurements. */
  queueFit(options: XYFitViewOptions = {}): void {
    this.fitPending = options;
    this.fitDone = false;
  }

  /** client px -> flow coords (react: screenToFlowPosition) */
  screenToFlow(clientX: number, clientY: number) {
    return this.store.screenToFlowPosition(clientX, clientY);
  }

  // ---------------- DOM wiring ----------------

  private initPanZoom(): void {
    this.store.domNode = this.pane().nativeElement;
    this.panZoom = XYPanZoom({
      domNode: this.pane().nativeElement,
      minZoom: this.minZoom(),
      maxZoom: this.maxZoom(),
      viewport: this.store.viewport(),
      translateExtent: [
        [-1e6, -1e6],
        [1e6, 1e6],
      ],
      onDraggingChange: () => undefined,
      onPanZoom: (_e, viewport) => {
        this.userTouchedViewport = true;
        this.store.viewport.set(viewport);
      },
      onPanZoomStart: () => undefined,
      onPanZoomEnd: () => undefined,
    });
    this.store.panZoom = this.panZoom;
    this.panZoom.update({
      noWheelClassName: 'nowheel',
      noPanClassName: 'nopan',
      preventScrolling: true,
      panOnScroll: false,
      panOnScrollMode: PanOnScrollMode.Free,
      panOnScrollSpeed: 0.5,
      panOnDrag: true,
      userSelectionActive: false,
      zoomOnPinch: true,
      zoomOnScroll: true,
      zoomOnDoubleClick: true,
      zoomActivationKeyPressed: false,
      lib: 'xy',
      onTransformChange: () => undefined,
      connectionInProgress: false,
      paneDragThreshold: 0,
    });
  }

  private syncDom(): void {
    this.observeNodes();
    this.syncDraggers();
    this.tryPendingFit();
  }

  /** ResizeObserver -> store.updateNodeInternals (react: useResizeHandler measureNodes) */
  private observeNodes(): void {
    this.ro ??= new ResizeObserver((entries) => {
      const updates = new Map<string, { id: string; nodeElement: HTMLDivElement }>();
      for (const entry of entries) {
        const el = entry.target as HTMLDivElement;
        const id = el.dataset['xyNodeId'];
        // hidden / detached elements report 0x0; measuring them would wipe real measurements
        if (!id || !entry.contentRect.width) continue;
        updates.set(id, { id, nodeElement: el });
      }
      if (updates.size) this.store.updateNodeInternals(updates);
    });
    const updates = new Map<string, { id: string; nodeElement: HTMLDivElement }>();
    for (const ref of this.nodeEls()) {
      const el = ref.nativeElement;
      if (!this.tracked.has(el)) {
        this.tracked.add(el);
        this.ro.observe(el);
      }
      const id = el.dataset['xyNodeId'];
      // background tabs pause ResizeObserver callbacks; sync current sizes once as a fallback
      if (id && el.offsetWidth > 0) updates.set(id, { id, nodeElement: el });
    }
    if (updates.size) this.store.updateNodeInternals(updates);
  }

  /** Attach/reuse an XYDrag instance per .xy-node element; XYDrag drives live positions through the store */
  private syncDraggers(): void {
    const live = new Set<string>();
    for (const ref of this.nodeEls()) {
      const el = ref.nativeElement;
      const id = el.dataset['xyNodeId'];
      if (!id) continue;
      live.add(id);
      let drag = this.drags.get(id);
      if (!drag) {
        drag = XYDrag({
          getStoreItems: () => this.dragStore(),
          onDragStop: (_e, _items, node) => this.nodeDragStop.emit(node as XYNode),
        });
        this.drags.set(id, drag);
      }
      // noDragClassName: pressing a handle must not trigger node dragging
      drag.update({
        domNode: el,
        nodeId: id,
        noDragClassName: 'xy-handle',
        isSelectable: true,
      });
    }
    for (const [id, drag] of this.drags) {
      if (!live.has(id)) {
        drag.destroy();
        this.drags.delete(id);
      }
    }
  }

  /** StoreItems view for XYDrag (react: the zustand store doubles as XYDrag's store) */
  private dragStore() {
    return {
      nodes: this.store.nodes(),
      nodeLookup: this.store.nodeLookup(),
      edges: this.store.edges(),
      nodeExtent: this.store.nodeExtent,
      snapGrid: [1, 1] as [number, number],
      snapToGrid: false,
      nodeOrigin: this.store.nodeOrigin,
      multiSelectionActive: false,
      domNode: this.store.domNode,
      transform: this.store.transform(),
      autoPanOnNodeDrag: false,
      nodesDraggable: this.nodesDraggable() && !this.readonlyMode(),
      selectNodesOnDrag: true,
      nodeDragThreshold: 0,
      panBy: async () => false,
      unselectNodesAndEdges: () => undefined,
      updateNodePositions: (
        items: Map<string, { position: { x: number; y: number } }>,
        dragging?: boolean,
      ) => this.store.updateNodePositions(items, dragging),
    };
  }

  private tryPendingFit(): Promise<boolean> {
    if (!this.fitPending) return Promise.resolve(false);
    if (!this.store.nodesInitialized()) return Promise.resolve(false);
    const rect = this.pane()?.nativeElement.getBoundingClientRect();
    if (!rect || rect.width < 50 || rect.height < 50) return Promise.resolve(false);
    const opts = this.fitPending;
    this.fitPending = null;
    this.fitDone = true;
    this.userTouchedViewport = false;
    return this.store.fitView(opts);
  }

  // ---------------- keyboard ----------------

  @HostListener('document:keydown', ['$event'])
  protected onDocumentKeyDown(event: KeyboardEvent): void {
    if (this.readonlyMode()) return;
    if (isInputDOMNode(event)) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      this.store.removeSelected();
    }
  }

  // ---------------- node / pane interaction ----------------

  protected onNodePointerDown(event: PointerEvent, node: XYNode): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    this.store.selectNode(node.id, event.ctrlKey || event.metaKey);
    this.nodeClick.emit(node);
  }

  protected onPaneClick(event: MouseEvent): void {
    if (event.target !== this.pane().nativeElement) return;
    this.store.deselectAll();
    this.paneClick.emit();
  }

  // ---------------- connecting (XYHandle) ----------------

  protected onHandlePointerDown(event: PointerEvent, node: XYNode, handle: XYHandleDef): void {
    event.stopPropagation();
    // Must not preventDefault on mouse: the browser would then suppress subsequent compatibility
    // mousemove/mouseup, and XYHandle drives the drag-line via exactly those events (only touch
    // needs default gesture prevention)
    if (event.pointerType !== 'mouse') event.preventDefault();
    if (this.readonlyMode()) return;
    if (event.button !== 0 || handle.type !== 'source') return;
    const internal = this.store.nodeLookup().get(node.id);
    const fromHandle =
      internal?.internals.handleBounds?.source?.find((h) => h.id === handle.id) ?? null;
    if (!fromHandle) return;
    this.connectFromHandle = fromHandle;
    // Drag listening / nearest-handle snapping / validity checks are all delegated to XYHandle
    XYHandle.onPointerDown(event, {
      autoPanOnConnect: false,
      connectionMode: ConnectionMode.Strict,
      connectionRadius: this.connectionRadius(),
      domNode: this.pane().nativeElement,
      handleId: handle.id ?? null,
      nodeId: node.id,
      isTarget: false,
      nodeLookup: this.store.nodeLookup(),
      lib: 'xy',
      flowId: this.flowId,
      handleDomNode: event.currentTarget as Element,
      dragThreshold: 0,
      getTransform: () => this.store.transform(),
      getFromHandle: () => this.connectFromHandle,
      panBy: async () => false,
      updateConnection: (c) => {
        if ('inProgress' in c && c.from) this.store.connection.set(c);
        else this.store.connection.set(initialConnection);
      },
      cancelConnection: () => {
        this.store.connection.set(initialConnection);
        this.connectFromHandle = null;
      },
      onConnect: (conn) => {
        this.store.connection.set(initialConnection);
        this.connectFromHandle = null;
        this.connect.emit(conn);
      },
      // XYHandle's callback parameter is Edge | Connection; normalize to Connection before emitting out
      isValidConnection: (conn) =>
        this.isValidConnection()({
          source: conn.source,
          target: conn.target,
          sourceHandle: conn.sourceHandle ?? null,
          targetHandle: conn.targetHandle ?? null,
        }),
    });
  }

  /** Rubber-band geometry from store.connection.
   * Caveat (same reason react derives its connection from the raw one): XYHandle's `to` is
   * pane-relative px (raw mouse pos), while the ghost renders inside the transformed viewport —
   * project `to` back into flow coords or it lands at transform(px) instead of the cursor. */
  protected readonly ghost = computed(() => {
    const c = this.store.connection();
    if (!c.inProgress || !('from' in c) || !c.from) return null;
    const cin = c as ConnectionInProgress;
    const to = this.store.project(cin.to);
    const [d] = getBezierPath({
      sourceX: cin.from.x,
      sourceY: cin.from.y,
      sourcePosition: cin.fromPosition,
      targetX: to.x,
      targetY: to.y,
      targetPosition: cin.toPosition,
    });
    return { d, valid: cin.isValid === true };
  });

  // ---------------- edges ----------------

  protected readonly edgeGeoms = computed<EdgeGeom[]>(() => {
    // direct dependency reads (see renderNodes): keep the view linked to both source signals
    this.store.nodes();
    this.store.edges();
    const lookup = this.store.nodeLookup();
    const out: EdgeGeom[] = [];
    for (const e of this.store.edges()) {
      const sourceNode = lookup.get(e.source);
      const targetNode = lookup.get(e.target);
      if (!sourceNode || !targetNode) continue;
      // Anchor/orientation resolution is done by the library's getEdgePosition
      const pos = getEdgePosition({
        id: e.id,
        sourceNode,
        sourceHandle: e.sourceHandle ?? null,
        targetNode,
        targetHandle: e.targetHandle ?? null,
        connectionMode: ConnectionMode.Strict,
      });
      if (!pos) continue;
      const [d, labelX, labelY] = getBezierPath({
        sourceX: pos.sourceX,
        sourceY: pos.sourceY,
        sourcePosition: pos.sourcePosition,
        targetX: pos.targetX,
        targetY: pos.targetY,
        targetPosition: pos.targetPosition,
      });
      out.push({ id: e.id, d, label: e.label, labelX, labelY, edge: e, selected: !!e.selected });
    }
    return out;
  });

  protected onEdgePointerDown(event: PointerEvent, edge: XYEdge): void {
    event.stopPropagation();
    if (event.button !== 0) return;
    this.store.selectEdge(edge.id, event.ctrlKey || event.metaKey);
  }

  // ---------------- context menu / templates ----------------

  protected onNodeContext(event: MouseEvent, node: XYNode): void {
    event.preventDefault();
    event.stopPropagation();
    this.nodeContextMenu.emit({ x: event.clientX, y: event.clientY, node, edge: null });
  }
  protected onEdgeContext(event: MouseEvent, edge: XYEdge): void {
    event.preventDefault();
    event.stopPropagation();
    this.edgeContextMenu.emit({ x: event.clientX, y: event.clientY, node: null, edge });
  }
  protected onPaneContext(event: MouseEvent): void {
    event.preventDefault();
    this.paneContextMenu.emit({ x: event.clientX, y: event.clientY, node: null, edge: null });
  }

  /** kind -> template ref map, rebuilt only when the projected template list changes */
  protected readonly tplByType = computed<Record<string, TemplateRef<{ $implicit: XYNode }>>>(() => {
    const map: Record<string, TemplateRef<{ $implicit: XYNode }>> = {};
    for (const t of this.nodeTpls()) map[t.xyNodeTpl()] = t.tpl;
    return map;
  });

  protected handlesOf(n: XYNode): XYHandleDef[] {
    // handles must stay in the DOM even in read-only mode: getEdgePosition needs
    // handleBounds (measured from .source/.target elements) to draw edges
    const declared = (n as { handles?: XYHandleDef[] }).handles;
    return declared?.length ? declared : DEFAULT_HANDLES;
  }

  /** Used in templates to compare handle orientation without string literals */
  protected readonly Position = Position;
}
