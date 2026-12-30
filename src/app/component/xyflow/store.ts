import { Injectable, computed, signal } from '@angular/core';
import {
  EdgeChangeset,
  NodeChangeset,
  adoptUserNodes,
  fitViewport,
  getDeselectionChanges,
  getSelectionChanges,
  pointToRendererPoint,
  selectionChange,
  updateNodeInternals as updateNodeInternalsSystem,
  initialConnection,
  type CoordinateExtent,
  type InternalNodeUpdate,
  type NodeOrigin,
  type PanZoomInstance,
  type ParentLookup,
  type NodeLookup,
  type XYPosition,
} from '@xyflow/system';
import type {
  InternalNodeBase,
  XYConnectionState,
  XYEdge,
  XYEdgeChange,
  XYFitViewOptions,
  XYNode,
  XYNodeChange,
  XYViewport,
} from './types';

/**
 * Framework store for one flow instance — the Angular counterpart of the zustand store in
 * @xyflow/react / the shallowRef store returned by `useVueFlow()` in @xyflow/vue.
 *
 * Contract (identical to the official adapters):
 *  - `nodes` / `edges` signals are the SINGLE source of truth; a node's position lives on the
 *    node itself. There are no side maps for positions / viewports / sizes.
 *  - Every mutation is expressed as `NodeChange[]` / `EdgeChange[]` and goes through
 *    `emitNodeChanges` / `emitEdgeChanges` (which wrap @xyflow/system's NodeChangeset /
 *    EdgeChangeset). `applyTo` semantics match `applyNodeChanges`.
 *  - Uncontrolled mode (defaultNodes/defaultEdges set → hasDefaultNodes): the store applies
 *    changes to itself, then notifies the host.
 *  - Controlled mode (nodes/edges inputs set): the store only notifies the host; the host is
 *    expected to apply the changes (e.g. via applyNodeChanges). If it does not, state reverts
 *    on the next sync — exactly like controlled <ReactFlow nodes={...} without onNodesChange.
 *
 * API mapping (react / vue -> here):
 *   reactFlowInstance.setNodes / vueFlow.setNodes   -> store.setNodes
 *   addNodes / addEdges                            -> addNodes / addEdges
 *   updateNode(id, patch)                          -> updateNode
 *   onNodesChange(changes)                         -> onNodesChange callback (flat array)
 *   rfInstance.project / vueFlow.project           -> project (pane-relative px -> flow)
 *   rfInstance.screenToFlowPosition                -> screenToFlowPosition
 *   fitView(options) / setViewport                 -> fitView / setViewport
 */
@Injectable()
export class XyFlowStore {
  // ---------------- state (single source of truth) ----------------
  readonly nodes = signal<XYNode[]>([]);
  readonly edges = signal<XYEdge[]>([]);
  readonly viewport = signal<XYViewport>({ x: 0, y: 0, zoom: 1 });
  /** [x, y, zoom] — what XYDrag / XYHandle / getEdgePosition expect */
  readonly transform = computed<[number, number, number]>(() => {
    const { x, y, zoom } = this.viewport();
    return [x, y, zoom];
  });
  /** Live connection state (react: store.connection). Drives the rubber-band line. */
  readonly connection = signal<XYConnectionState>(initialConnection);

  // ---------------- options (wired by the component) ----------------
  /** true when the host used defaultNodes/defaultEdges -> store self-applies changes */
  hasDefaultNodes = false;
  hasDefaultEdges = false;
  /** Host-wired emitters (component maps these to Angular outputs) */
  onNodesChange?: (changes: XYNodeChange[]) => void;
  onEdgesChange?: (changes: XYEdgeChange[]) => void;
  /** DOM wiring */
  panZoom: PanZoomInstance | null = null;
  domNode: HTMLElement | null = null;
  nodeOrigin: NodeOrigin = [0, 0];
  nodeExtent: CoordinateExtent = [
    [-Infinity, -Infinity],
    [Infinity, Infinity],
  ];
  minZoom = 0.15;
  maxZoom = 2.5;

  // ---------------- derived lookups (persistent Maps, adopted on each nodes change) ----------------
  private readonly _nodeLookup: NodeLookup<InternalNodeBase<XYNode>> = new Map();
  private readonly _parentLookup: ParentLookup<InternalNodeBase<XYNode>> = new Map();
  /** one computed hop: nodes -> adopted lookup (kept flat: multi-hop computed chains
   * across objects do not reliably mark the consuming view dirty in zoneless CD) */
  readonly nodeLookup = computed(() => {
    adoptUserNodes(this.nodes(), this._nodeLookup, this._parentLookup, {
      nodeOrigin: this.nodeOrigin,
      nodeExtent: this.nodeExtent,
      checkEquality: true,
    });
    return this._nodeLookup;
  });
  /** derived straight from the user array: a node counts as measured once `measured` is filled */
  readonly nodesInitialized = computed(() => {
    const nodes = this.nodes();
    return nodes.length > 0 && nodes.every((n) => !!n.measured?.width && !!n.measured?.height);
  });
  readonly edgeLookup = computed<Map<string, XYEdge>>(() => {
    const m: Map<string, XYEdge> = new Map();
    for (const e of this.edges()) m.set(e.id, e);
    return m;
  });

  // ---------------- node / edge setters ----------------
  setNodes(nodes: XYNode[]): void {
    // adoptUserNodes rebuilds internal nodes from the user array and resets measured/handleBounds
    // unless the user node carries them. Same-id swaps (policy edits, label updates) keep the DOM
    // elements untouched, so ResizeObserver never fires and edges would stay hidden (getEdgePosition
    // treats unmeasured nodes as uninitialized) -> carry the previous measurements over by id.
    if (this._nodeLookup.size) {
      nodes = nodes.map((n) => {
        if (n.measured?.width) return n;
        const old = this._nodeLookup.get(n.id);
        if (!old?.measured?.width) return n;
        return { ...n, measured: { ...old.measured } };
      });
    }
    this.nodes.set(nodes);
  }
  setEdges(edges: XYEdge[]): void {
    this.edges.set(edges);
  }
  /** react useReactFlow().addNodes: in uncontrolled mode the add change self-applies; in
   * controlled mode the host receives the add change and applies it to its own array */
  addNodes(add: XYNode[] | ((nodes: XYNode[]) => XYNode[])): void {
    const items = typeof add === 'function' ? add(this.nodes()) : add;
    this.emitNodeChanges(items.map((n) => ({ id: n.id, type: 'add', item: n }) as XYNodeChange));
  }
  addEdges(add: XYEdge[] | ((edges: XYEdge[]) => XYEdge[])): void {
    const items = typeof add === 'function' ? add(this.edges()) : add;
    this.emitEdgeChanges(items.map((e) => ({ id: e.id, type: 'add', item: e }) as XYEdgeChange));
  }
  /** react: getNodes() / getNode(id) return user nodes (copies), getInternalNode via nodeLookup */
  getNodes(): XYNode[] {
    return this.nodes().map((n) => ({ ...n }));
  }
  getNode(id: string): XYNode | undefined {
    return this.nodeLookup().get(id)?.internals.userNode;
  }
  getEdges(): XYEdge[] {
    return this.edges().map((e) => ({ ...e }));
  }
  getEdge(id: string): XYEdge | undefined {
    return this.edgeLookup().get(id);
  }
  /** react: toObject() = { nodes, edges, viewport } */
  toObject(): { nodes: XYNode[]; edges: XYEdge[]; viewport: XYViewport } {
    return { nodes: this.getNodes(), edges: this.getEdges(), viewport: this.getViewport() };
  }
  /** react useReactFlow().updateNode sugar on the replace change */
  updateNodeData(id: string, patch: Record<string, unknown>): void {
    const node = this.nodes().find((n) => n.id === id);
    if (!node) return;
    this.emitNodeChanges([
      { id, type: 'replace', item: { ...node, data: { ...node.data, ...patch } } },
    ]);
  }
  /** react/vue `updateNode(id, patch)` — a replace change through the changes protocol */
  updateNode(id: string, patch: Partial<XYNode> | ((n: XYNode) => Partial<XYNode>)): void {
    const node = this.nodes().find((n) => n.id === id);
    if (!node) return;
    const p = typeof patch === 'function' ? patch(node) : patch;
    this.emitNodeChanges([{ id, type: 'replace', item: { ...node, ...p } }]);
  }
  updateEdge(oldEdge: XYEdge, newEdge: XYEdge): void {
    this.emitEdgeChanges([
      { id: oldEdge.id, type: 'replace', item: { ...oldEdge, ...newEdge } },
    ]);
  }

  // ---------------- change protocol (the ONLY mutation channel) ----------------
  emitNodeChanges(changes: XYNodeChange[]): void {
    if (!changes.length) return;
    const set = new NodeChangeset<XYNode>(changes);
    if (this.hasDefaultNodes) this.nodes.set(set.applyTo(this.nodes()));
    this.onNodesChange?.(set.toArray());
  }
  emitEdgeChanges(changes: XYEdgeChange[]): void {
    if (!changes.length) return;
    const set = new EdgeChangeset<XYEdge>(changes);
    if (this.hasDefaultEdges) this.edges.set(set.applyTo(this.edges()));
    this.onEdgesChange?.(set.toArray());
  }

  /** XYDrag calls this on drag start / every drag move / drag stop (with dragging flag) */
  updateNodePositions(
    items: Map<string, { position: XYPosition }>,
    dragging = false,
  ): void {
    const changes: XYNodeChange[] = [];
    for (const [id, item] of items) {
      changes.push({ id, type: 'position', position: item.position, dragging });
    }
    this.emitNodeChanges(changes);
  }

  /** ResizeObserver feed-in: measures size + handle bounds, then emits dimension changes */
  updateNodeInternals(updates: Map<string, InternalNodeUpdate>): void {
    // touch the computed so the lookup is up to date before measuring
    const lookup = this.nodeLookup();
    const { changes } = updateNodeInternalsSystem(
      updates,
      lookup,
      this._parentLookup,
      this.domNode,
      this.nodeOrigin,
      this.nodeExtent,
    );
    if (changes.length) this.emitNodeChanges(changes as XYNodeChange[]);
  }

  // ---------------- selection (SelectionChange protocol, like react store.addSelectedNodes) ----------------
  selectNode(id: string, additive = false): void {
    const lookup = this.nodeLookup();
    const node = lookup.get(id);
    if (!node || node.selectable === false) return;
    if (additive) {
      this.emitNodeChanges([selectionChange(id, !node.selected)]);
      return;
    }
    // react: getSelectionChanges(nodeLookup, new Set([id])) — selects id, deselects everything else
    this.emitNodeChanges(getSelectionChanges(lookup, new Set([id])));
  }
  selectEdge(id: string, additive = false): void {
    const lookup = this.edgeLookup();
    const edge = lookup.get(id);
    if (!edge || edge.selectable === false) return;
    if (additive) {
      this.emitEdgeChanges([selectionChange(id, !edge.selected) as XYEdgeChange]);
      return;
    }
    this.emitEdgeChanges(getSelectionChanges(lookup, new Set([id])) as XYEdgeChange[]);
  }
  deselectAll(): void {
    const nodeChanges = getDeselectionChanges(this.nodeLookup(), null) as XYNodeChange[];
    const edgeChanges = getDeselectionChanges(this.edgeLookup(), null) as XYEdgeChange[];
    this.emitNodeChanges(nodeChanges);
    this.emitEdgeChanges(edgeChanges);
  }

  /** react: deleteElements({ nodes, edges }) — falls back to the selection when empty */
  deleteElements(opts: { nodes?: { id: string }[]; edges?: { id: string }[] } = {}): void {
    if (!opts.nodes?.length && !opts.edges?.length) {
      this.removeSelected();
      return;
    }
    const ids = new Set((opts.nodes ?? []).map((n) => n.id));
    const eids = new Set((opts.edges ?? []).map((e) => e.id));
    this.emitNodeChanges(
      this.nodes()
        .filter((n) => ids.has(n.id) && n.deletable !== false)
        .map((n) => ({ id: n.id, type: 'remove' }) as XYNodeChange),
    );
    this.emitEdgeChanges(
      this.edges()
        .filter((e) => eids.has(e.id) && e.deletable !== false)
        .map((e) => ({ id: e.id, type: 'remove' }) as XYEdgeChange),
    );
  }

  /** Delete/Backspace semantics: every selected + deletable element emits a remove change */
  removeSelected(): void {
    const nodeChanges = this.nodes()
      .filter((n) => n.selected && n.deletable !== false)
      .map((n) => ({ id: n.id, type: 'remove' }) as XYNodeChange);
    const edgeChanges = this.edges()
      .filter((e) => e.selected && e.deletable !== false)
      .map((e) => ({ id: e.id, type: 'remove' }) as XYEdgeChange);
    this.emitNodeChanges(nodeChanges);
    this.emitEdgeChanges(edgeChanges);
  }

  // ---------------- coordinate + viewport helpers ----------------
  /** pane-relative client px -> flow coords (react: project / screenToFlowPosition math) */
  project(position: XYPosition): XYPosition {
    return pointToRendererPoint(position, this.transform());
  }
  screenToFlowPosition(clientX: number, clientY: number): XYPosition {
    const rect = this.domNode?.getBoundingClientRect();
    return this.project({ x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0) });
  }
  flowToScreen(position: XYPosition): XYPosition {
    const rect = this.domNode?.getBoundingClientRect();
    const [tx, ty, zoom] = this.transform();
    return {
      x: position.x * zoom + tx + (rect?.left ?? 0),
      y: position.y * zoom + ty + (rect?.top ?? 0),
    };
  }
  getViewport(): XYViewport {
    return this.viewport();
  }
  setViewport(v: XYViewport, opts?: { duration?: number }): void {
    if (!this.panZoom) {
      this.viewport.set(v);
      return;
    }
    void this.panZoom
      .setViewport(v, opts?.duration != null ? { duration: opts.duration } : undefined)
      .then(() => this.viewport.set(this.panZoom!.getViewport()));
  }
  /** react: rfInstance.fitView(options). Returns false when the pane has no usable size yet. */
  fitView(options: XYFitViewOptions = {}): Promise<boolean> {
    const rect = this.domNode?.getBoundingClientRect();
    if (!this.panZoom || !rect || rect.width < 50 || rect.height < 50 || !this.nodes().length) {
      return Promise.resolve(false);
    }
    let nodes = this.nodeLookup();
    if (options.nodes?.length) {
      const sel: NodeLookup<InternalNodeBase<XYNode>> = new Map();
      for (const { id } of options.nodes) {
        const n = this.nodeLookup().get(id);
        if (n) sel.set(id, n);
      }
      nodes = sel;
    }
    return fitViewport(
      {
        nodes,
        width: rect.width,
        height: rect.height,
        panZoom: this.panZoom,
        minZoom: options.minZoom ?? this.minZoom,
        maxZoom: options.maxZoom ?? this.maxZoom,
      },
      { padding: options.padding ?? 0.1, duration: options.duration ?? 200 },
    ).then((ok) => {
      this.viewport.set(this.panZoom!.getViewport());
      return ok;
    });
  }
}
