import {
  EdgeChangeset,
  NodeChangeset,
  dimensionChange,
} from '@xyflow/system';
import { XyFlowStore } from './store';
import type { XYEdge, XYNode, XYNodeChange } from './types';

const node = (id: string, x = 0, y = 0): XYNode => ({ id, type: 'n', position: { x, y }, data: {} });
const edge = (id: string, source: string, target: string): XYEdge => ({ id, source, target });

describe('XyFlowStore', () => {
  let store: XyFlowStore;
  let emittedNodes: XYNodeChange[][];

  beforeEach(() => {
    store = new XyFlowStore();
    emittedNodes = [];
    store.onNodesChange = (c) => emittedNodes.push(c);
  });

  // ---------------- adoption / nodeLookup ----------------

  it('adopts user nodes into a persistent nodeLookup', () => {
    store.setNodes([node('a', 10, 20), node('b')]);
    const lookup = store.nodeLookup();
    expect(lookup.size).toBe(2);
    expect(lookup.get('a')!.internals.positionAbsolute).toEqual({ x: 10, y: 20 });
    expect(lookup.get('a')!.internals.userNode).toBe(store.nodes()[0]);
  });

  it('is not initialized until every node is measured; dimensions changes flip it', () => {
    store.hasDefaultNodes = true;
    store.setNodes([node('a')]);
    expect(store.nodesInitialized()).toBe(false);
    store.emitNodeChanges([dimensionChange('a', { width: 100, height: 50 })]);
    expect(store.nodes()[0]!.measured).toEqual({ width: 100, height: 50 });
    expect(store.nodesInitialized()).toBe(true);
  });

  // ---------------- change protocol: uncontrolled vs controlled ----------------

  it('uncontrolled mode: position changes self-apply to the nodes signal (position lives on the node)', () => {
    store.hasDefaultNodes = true;
    store.setNodes([node('a'), node('b')]);
    store.updateNodePositions(new Map([['a', { position: { x: 5, y: 7 } }]]), true);
    expect(store.nodes()[0]!.position).toEqual({ x: 5, y: 7 });
    // other node untouched
    expect(store.nodes()[1]!.position).toEqual({ x: 0, y: 0 });
    // the host was notified with dragging flag (react parity)
    expect(emittedNodes).toHaveLength(1);
    expect(emittedNodes[0]![0]).toEqual({ id: 'a', type: 'position', position: { x: 5, y: 7 }, dragging: true });
  });

  it('controlled mode: changes are emitted but NOT applied (host must apply, or state reverts)', () => {
    store.setNodes([node('a')]);
    const before = store.nodes();
    store.updateNodePositions(new Map([['a', { position: { x: 99, y: 99 } }]]), true);
    expect(store.nodes()).toBe(before); // untouched — like controlled <ReactFlow> without applying changes
    expect(emittedNodes).toHaveLength(1);
  });

  it('host-side apply through NodeChangeset matches store self-apply', () => {
    // controlled host pattern: apply the emitted changes to the host's own array
    const host = [node('a')];
    store.setNodes(host);
    store.updateNodePositions(new Map([['a', { position: { x: 3, y: 4 } }]]));
    const changes = emittedNodes[0]!;
    const applied = new NodeChangeset<XYNode>(changes).applyTo(host);
    expect(applied[0]!.position).toEqual({ x: 3, y: 4 });
  });

  // ---------------- node / edge mutation actions ----------------

  it('addNodes / addEdges append elements (uncontrolled)', () => {
    store.hasDefaultNodes = true;
    store.hasDefaultEdges = true;
    store.setNodes([node('a')]);
    store.addNodes([node('b', 1, 1)]);
    expect(store.nodes().map((n) => n.id)).toEqual(['a', 'b']);
    store.addEdges([edge('e1', 'a', 'b')]);
    expect(store.edgeLookup().has('e1')).toBe(true);
  });

  it('updateNode emits a replace change and applies it in uncontrolled mode', () => {
    store.hasDefaultNodes = true;
    store.setNodes([node('a')]);
    store.updateNode('a', { data: { hi: true } });
    expect(store.nodes()[0]!.data).toEqual({ hi: true });
  });

  it('remove changes delete elements (uncontrolled)', () => {
    store.hasDefaultNodes = true;
    store.hasDefaultEdges = true;
    store.setNodes([node('a'), node('b')]);
    store.setEdges([edge('e1', 'a', 'b')]);
    store.emitNodeChanges([{ id: 'a', type: 'remove' }]);
    store.emitEdgeChanges([{ id: 'e1', type: 'remove' }]);
    expect(store.nodes().map((n) => n.id)).toEqual(['b']);
    expect(store.edges()).toHaveLength(0);
  });

  // ---------------- selection ----------------

  it('selectNode moves selection to the clicked node (single-select semantics)', () => {
    store.hasDefaultNodes = true;
    store.setNodes([node('a'), node('b')]);
    store.selectNode('a');
    store.selectNode('b');
    expect(store.nodes().map((n) => [n.id, !!n.selected])).toEqual([
      ['a', false],
      ['b', true],
    ]);
  });

  it('selectNode with additive toggles without clearing the rest', () => {
    store.hasDefaultNodes = true;
    store.setNodes([node('a'), node('b')]);
    store.selectNode('a');
    store.selectNode('b', true);
    expect(store.nodes().every((n) => n.selected)).toBe(true);
    store.selectNode('a', true); // deselect a only
    expect(store.nodes().map((n) => !!n.selected)).toEqual([false, true]);
  });

  it('removeSelected emits remove changes only for selected + deletable elements', () => {
    store.hasDefaultNodes = true;
    store.setNodes([
      { ...node('a'), selected: true },
      { ...node('b'), selected: true, deletable: false },
      node('c'),
    ]);
    store.removeSelected();
    expect(store.nodes().map((n) => n.id)).toEqual(['b', 'c']);
  });

  it('selectEdge + keyboard-delete protocol works on edges too', () => {
    store.hasDefaultEdges = true;
    store.setEdges([edge('e1', 'a', 'b'), edge('e2', 'b', 'a')]);
    store.selectEdge('e1');
    expect(store.edges().map((e) => !!e.selected)).toEqual([true, false]);
    store.removeSelected();
    expect(store.edges().map((e) => e.id)).toEqual(['e2']);
  });

  it('deselectAll clears node and edge selection', () => {
    store.hasDefaultNodes = true;
    store.hasDefaultEdges = true;
    store.setNodes([{ ...node('a'), selected: true }]);
    store.setEdges([{ ...edge('e1', 'a', 'a'), selected: true }]);
    store.deselectAll();
    expect(store.nodes()[0]!.selected).toBe(false);
    expect(store.edges()[0]!.selected).toBe(false);
  });

  // ---------------- coordinates / viewport ----------------

  it('project maps pane px -> flow coords via viewport transform', () => {
    store.viewport.set({ x: 100, y: 50, zoom: 2 });
    expect(store.project({ x: 300, y: 150 })).toEqual({ x: 100, y: 50 });
  });

  it('setViewport without panZoom updates the viewport signal (source of truth)', () => {
    store.setViewport({ x: 1, y: 2, zoom: 1.5 });
    expect(store.getViewport()).toEqual({ x: 1, y: 2, zoom: 1.5 });
    expect(store.transform()).toEqual([1, 2, 1.5]);
  });

  it('fitView is a no-op without panZoom (invisible pane guard)', async () => {
    await expect(store.fitView()).resolves.toBe(false);
  });

  // ---------------- EdgeChangeset sanity (used by host) ----------------

  it('EdgeChangeset applyTo replaces edges (updateEdge)', () => {
    store.hasDefaultEdges = true;
    store.setEdges([edge('e1', 'a', 'b')]);
    store.updateEdge(edge('e1', 'a', 'b'), { ...edge('e1', 'a', 'c'), label: 'x' });
    expect(store.edges()[0]!.target).toBe('c');
    expect(new EdgeChangeset([]).isEmpty()).toBe(true);
  });

  // ---------------- official instance-API parity (useReactFlow helpers) ----------------

  it('add change appends the node onto the array (react addNodes semantics)', () => {
    store.hasDefaultNodes = true;
    store.setNodes([node('a')]);
    store.emitNodeChanges([{ id: 'c', type: 'add', item: { ...node('c'), position: { x: 9, y: 9 } } }]);
    expect(store.nodes().map((n) => n.id)).toEqual(['a', 'c']);
    expect(store.nodes()[1]!.position).toEqual({ x: 9, y: 9 });
  });

  it('controlled mode: add change is emitted, host decides to apply it', () => {
    const host = [node('a')];
    store.setNodes(host);
    const received: XYNodeChange[] = [];
    store.onNodesChange = (c) => received.push(...c);
    store.emitNodeChanges([{ id: 'c', type: 'add', item: node('c') }]);
    expect(store.nodes()).toEqual(host); // not self-applied
    expect(received[0]!.type).toBe('add');
    expect(new NodeChangeset<XYNode>(received).applyTo(host).map((n) => n.id)).toEqual(['a', 'c']);
  });

  it('deleteElements emits remove changes for the given ids (respecting deletable)', () => {
    store.hasDefaultNodes = true;
    store.setNodes([node('a'), { ...node('b'), deletable: false }]);
    store.deleteElements({ nodes: [{ id: 'a' }, { id: 'b' }] });
    expect(store.nodes().map((n) => n.id)).toEqual(['b']);
  });

  it('toObject snapshots nodes + edges + viewport', () => {
    store.setNodes([node('a')]);
    store.setEdges([edge('e1', 'a', 'a')]);
    store.setViewport({ x: 3, y: 4, zoom: 2 });
    const obj = store.toObject();
    expect(obj.nodes.map((n) => n.id)).toEqual(['a']);
    expect(obj.edges.map((e) => e.id)).toEqual(['e1']);
    expect(obj.viewport).toEqual({ x: 3, y: 4, zoom: 2 });
  });

  it('updateNodeData merges into node.data through a replace change', () => {
    store.hasDefaultNodes = true;
    store.setNodes([{ ...node('a'), data: { label: 'x', keep: 1 } }]);
    store.updateNodeData('a', { label: 'y' });
    expect(store.nodes()[0]!.data).toEqual({ label: 'y', keep: 1 });
  });
});
