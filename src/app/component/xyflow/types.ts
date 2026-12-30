import type { EdgeBase, NodeBase, NodeChange, EdgeChange, PaddingWithUnit } from '@xyflow/system';

/**
 * All protocol types are re-used from @xyflow/system directly — no home-grown parallel types.
 * Naming mirrors @xyflow/react / @xyflow/vue where an Angular equivalent exists:
 *   react: Node / Edge / NodeChange / EdgeChange / Connection / Viewport
 *   here:  XYNode / XYEdge / XYNodeChange / XYEdgeChange / XYConnection / XYViewport
 */
export type {
  Connection as XYConnection,
  ConnectionInProgress as XYConnectionInProgress,
  ConnectionState as XYConnectionState,
  ConnectionMode,
  EdgeChange,
  HandleType,
  InternalNodeBase,
  NodeBase,
  NodeChange,
  NodeHandle as XYHandleDef,
  Position,
  Viewport as XYViewport,
  XYPosition,
} from '@xyflow/system';

/** Node: native NodeBase; `position` lives on the node itself (single source of truth). */
export type XYNode = NodeBase<any, string>;

/** Edge: native EdgeBase; `label` is a rendering-layer extension. */
export type XYEdge = EdgeBase<any> & { label?: string };

/** Change payloads flowing through the onNodesChange / onEdgesChange protocol. */
export type XYNodeChange = NodeChange<XYNode>;
export type XYEdgeChange = EdgeChange<XYEdge>;

/** Context-menu event payloads (react: onNodeContextMenu(event, node) etc). */
export interface XYContextEvent {
  /** Screen coordinates (clientX/clientY) so the host can place a menu. */
  x: number;
  y: number;
  node: XYNode | null;
  edge: XYEdge | null;
}

/** Options accepted by the `fitView` input / store.fitView() (react: FitViewOptions). */
export interface XYFitViewOptions {
  padding?: PaddingWithUnit;
  duration?: number;
  minZoom?: number;
  maxZoom?: number;
  nodes?: { id: string }[];
}
