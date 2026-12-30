# xyflow Angular adapter

Angular binding layer for [`@xyflow/system`](https://www.npmjs.com/package/@xyflow/system)
(the engine that powers `@xyflow/react` / `@xyflow/vue` / `@xyflow/svelte`).
There is no official `@xyflow/angular`; this folder fills that gap and follows the
same 3-layer contract as the official adapters.

## Portability

Zero coupling: imports only `@angular/core`, `@angular/common`, `@xyflow/system`
and its own files. Copy the whole folder into any project with
**Angular ≥ 19** and `@xyflow/system ^1.0` and it works as-is.
(`ng-packagr`-ready if you want to publish it as its own library package.)

## Architecture (mirrors the official adapters)

| Layer | File | Role |
|---|---|---|
| Store (single source of truth) | `store.ts` `XyFlowStore` | signals for nodes/edges/viewport/connection; `adoptUserNodes` lookup; all mutations flow through `NodeChange[]/EdgeChange[]` (`NodeChangeset`/`EdgeChangeset` from the system package) |
| Component | `xy-flow.ts` `XyFlow` + `XyNodeTpl` | DOM, event translation, wiring `XYDrag` / `XYHandle` / `XYPanZoom`; per-instance store via component provider |
| Types | `types.ts` | re-exports system protocol types (`XY*` aliases), no parallel type system |

## Controlled / uncontrolled (identical semantics to react)

```html
<!-- uncontrolled: store self-applies changes, you just seed it -->
<xy-flow [defaultNodes]="nodes()" [defaultEdges]="edges()" />

<!-- controlled: (nodesChange) emits NodeChange[]; you must apply them -->
<xy-flow [nodes]="nodes()" [edges]="edges()" (nodesChange)="onNodesChange($event)" />
```

```ts
import { NodeChangeset } from '@xyflow/system';
onNodesChange(changes: XYNodeChange[]) {
  this.nodes = new NodeChangeset(changes).applyTo(this.nodes); // host-side apply
}
```

Custom node templates are projected with the `xyNodeTpl` directive:

```html
<xy-flow [defaultNodes]="nodes()">
  <ng-template xyNodeTpl="device" let-node>{{ node.data.label }}</ng-template>
</xy-flow>
```

## Notes

- `position` lives on the node object itself — never in a side table.
- The store computeds consumed by the template also read the source signals
  directly (`store.nodes()`); in zoneless CD a multi-hop computed chain across
  objects does not reliably mark the consuming view dirty. Keep that pattern.
- Tests: `store.spec.ts` (protocol semantics) and `xy-flow.spec.ts` (rendering +
  interaction wiring) run under `ng test` with no backend.
