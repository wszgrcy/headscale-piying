import type { XYEdge, XYNode, XYPosition } from '../xyflow/types';
import {
  AclRule,
  AliasKind,
  GraphDevice,
  GraphPolicy,
  classifyAlias,
  isPortCapableProto,
  resolveAlias,
  shortAlias,
  splitDst,
} from './alias';

/**
 * Pure-function build of policy(JSON) -> graph nodes/edges. Shared by the ACL graph tab and the demo page;
 * layout coordinates are initial values only, dragged nodes are preserved via the layout passed in by the caller.
 */

export type GraphMode = 'config' | 'device';

export const COL_SRC_X = 40;
export const COL_RULE_X = 430;
export const COL_DST_X = 830;
export const ROW_Y = 84;
export const RULE_Y = 118;

export interface AliasData {
  alias: string;
  aliasKind: AliasKind;
  devices: string[];
  /** Defined but not referenced by any rule */
  unused?: boolean;
}

export interface RuleData {
  /** Index of the representative member (first entry of the merged group); edges/context-menu actions locate via it */
  index: number;
  action: string;
  /** Explicitly configured protocol chip list; empty = unconfigured (shows an 'any' placeholder, storage default is any); adding is only allowed while unconfigured */
  protos: string[];
  srcCount: number;
  dstCount: number;
  /** Whether the configured protocol supports ports (unconfigured = true); decides port editability for the whole group */
  portCapable: boolean;
  /** Explicitly configured protocols within the group (deduped); empty = unconfigured */
  portWarn: boolean;
}

export interface DeviceData {
  name: string;
  user: string | null;
  tags: string[];
  ip: string;
  inactive?: boolean;
}

export interface VirtualData {
  label: string;
  inactive?: boolean;
}

/** Single node merged from an equivalence clique of fully interconnected devices (e.g. * -> *:*) */
export interface CliqueData {
  count: number;
  /** Member device names */
  members: string[];
  /** Matched rule chips (deduped), shown in the tooltip */
  chips: string[];
  inactive?: boolean;
}

export interface CtxMenu {
  x: number;
  y: number;
  kind: 'rule' | 'alias' | 'device' | 'clique' | 'vx' | 'edge' | 'pane';
  nodeId?: string;
  alias?: string;
  edge?: XYEdge | null;
}

// ------------------------------------------------------------------
// Rule merging: same action+src+dst counts as one group (one graph node); protocol differences show up in group members/chips
// ------------------------------------------------------------------

const groupKey = (r: AclRule) =>
  JSON.stringify([r.action ?? '', [...(r.src ?? [])].sort(), [...(r.dst ?? [])].sort()]);

/** Same action+src+dst counts as one group (the natural grouping of copied rule entries) */
export function groupAt(acls: AclRule[], idx: number): number[] {
  if (!acls[idx]) return [];
  const k = groupKey(acls[idx]);
  const out: number[] = [];
  acls.forEach((r, i) => {
    if (groupKey(r) === k) out.push(i);
  });
  return out;
}

/** Merge acl entries into logical rules (graph nodes) by action+src+dst; protocol differences only surface in group members/chips */
export function groupRules(acls: AclRule[]): { repr: number; members: number[] }[] {
  const byKey = new Map<string, number[]>();
  acls.forEach((r, i) => {
    const k = groupKey(r);
    const arr = byKey.get(k);
    if (arr) arr.push(i);
    else byKey.set(k, [i]);
  });
  return [...byKey.values()].map((members) => ({ repr: members[0]!, members }));
}

// ------------------------------------------------------------------
// Config graph: alias -> rule -> alias
// ------------------------------------------------------------------

export function buildConfigGraph(
  policy: GraphPolicy,
  devices: GraphDevice[],
  layout: Record<string, XYPosition>,
): { nodes: XYNode[]; edges: XYEdge[] } {
  const rules = policy.acls ?? [];

  const aliasOrder: string[] = [];
  const seen = new Set<string>();
  const touch = (alias: string) => {
    if (!seen.has(alias)) {
      seen.add(alias);
      aliasOrder.push(alias);
    }
  };

  const ruleDsts: { alias: string; ports?: string }[][] = [];
  rules.forEach((r) => {
    (r.src ?? []).forEach(touch);
    const dsts = (r.dst ?? []).map((d) => {
      const { alias, ports } = splitDst(d);
      touch(alias);
      return { alias, ports };
    });
    ruleDsts.push(dsts);
  });

  // Defined-but-unreferenced groups/hosts are drawn too (dashed marker), so newly created ones get feedback on the graph
  const referenced = new Set(seen);
  for (const g of Object.keys(policy.groups ?? {})) touch(g);
  for (const h of Object.keys(policy.hosts ?? {})) touch(h);

  const srcCol = new Map<string, number>();
  const dstCol = new Map<string, number>();
  aliasOrder.forEach((a) => {
    const isSrc = rules.some((r) => (r.src ?? []).includes(a));
    if (isSrc && !srcCol.has(a)) srcCol.set(a, srcCol.size);
    if (!isSrc && !dstCol.has(a)) dstCol.set(a, dstCol.size);
  });

  const aliasNodes: XYNode[] = aliasOrder.map((alias) => {
    const aliasKind = classifyAlias(alias, policy);
    const data: AliasData = {
      alias,
      aliasKind,
      devices: resolveAlias(alias, policy, devices),
      unused: !referenced.has(alias),
    };
    const x = dstCol.has(alias) ? COL_DST_X : COL_SRC_X;
    const y = (dstCol.get(alias) ?? srcCol.get(alias) ?? 0) * ROW_Y + 20;
    return {
      id: `al:${alias}`,
      type: 'alias',
      position: layout[`al:${alias}`] ?? { x, y },
      data,
    };
  });

  // 1:1 with upstream: one acl entry = one rule node, proto single value
  // acl entries with the same action+src/dst auto-merge into one node, protocols shown as a chip array
  const groups = groupRules(rules);
  const hasPortFn = (rr: AclRule) =>
    (rr.dst ?? []).some((d) => {
      const pp = splitDst(d).ports;
      return !!pp && pp !== '*';
    });
  const ruleNodes: XYNode[] = groups.map((g, gi) => {
    const r = rules[g.repr]!;
    const protos = [
      ...new Set(g.members.map((mi) => rules[mi]!.proto).filter((x): x is string => !!x)),
    ];
    const data: RuleData = {
      index: g.repr,
      action: r.action,
      protos,
      srcCount: (r.src ?? []).length,
      dstCount: (r.dst ?? []).length,
      portCapable: protos.every((p) => isPortCapableProto(p)),
      portWarn:
        hasPortFn(r) &&
        g.members.some((mi) => rules[mi]!.proto && !isPortCapableProto(rules[mi]!.proto)),
    };
    return {
      id: `rule:${g.repr}`,
      type: 'rule',
      position: layout[`rule:${g.repr}`] ?? { x: COL_RULE_X, y: gi * RULE_Y + 20 },
      data,
    };
  });

  const edges: XYEdge[] = [];
  for (const g of groups) {
    // Members share the same src/dst (merge key), so edges only need to be built once per representative entry
    const i = g.repr;
    const r = rules[i]!;
    for (const a of r.src ?? []) {
      edges.push({
        id: `s:${i}:${a}`,
        source: `al:${a}`,
        target: `rule:${i}`,
        sourceHandle: 'out',
        targetHandle: 'in',
        data: { dir: 'src', rule: i, alias: a },
      });
    }
    ruleDsts[i]!.forEach(({ alias, ports }) => {
      edges.push({
        id: `d:${i}:${alias}`,
        source: `rule:${i}`,
        target: `al:${alias}`,
        sourceHandle: 'out',
        targetHandle: 'in',
        label: ports,
        data: { dir: 'dst', rule: i, alias },
      });
    });
  }

  return { nodes: [...aliasNodes, ...ruleNodes], edges };
}

// ------------------------------------------------------------------
// Devices view: devices are nodes, edges = actual reachability (annotated with the matched rule and identity)
// ------------------------------------------------------------------

export function buildDeviceGraph(
  policy: GraphPolicy,
  devices: GraphDevice[],
  focus: string | null,
  layout: Record<string, XYPosition>,
): { nodes: XYNode[]; edges: XYEdge[] } {
  const virtuals = new Map<string, { label: string }>();
  const pairHits = new Map<string, { src: string; dst: string; chips: string[] }>();
  const nodeId = (name: string) =>
    name.startsWith('(') || name.startsWith('host:') ? `vx:${name}` : `dev:${name}`;

  (policy.acls ?? []).forEach((r, i) => {
    for (const sAlias of r.src ?? []) {
      const srcs = resolveAlias(sAlias, policy, devices);
      for (const dRaw of r.dst ?? []) {
        const { alias, ports } = splitDst(dRaw);
        const dsts = resolveAlias(alias, policy, devices);
        for (const s of srcs) {
          for (const d of dsts) {
            if (s === d) continue; // self-loops are meaningless, skip
            const key = `${s}→${d}`;
            const hit = pairHits.get(key) ?? { src: s, dst: d, chips: [] };
            hit.chips.push(`#${i + 1}·${shortAlias(sAlias)}${ports ? ' :' + ports : ''}`);
            pairHits.set(key, hit);
          }
        }
      }
    }
  });

  for (const { src, dst } of pairHits.values()) {
    if (src.startsWith('(') || src.startsWith('host:')) virtuals.set(src, { label: src });
    if (dst.startsWith('(') || dst.startsWith('host:')) virtuals.set(dst, { label: dst });
  }

  // ---------------- Equivalence clique merging ----------------
  // Mutually equivalent devices (reachable both ways for every pair, e.g. * -> *:*) are collapsed into a clique node:
  // "x devices talking among themselves"; internal edges disappear, external edge endpoints are remapped to the clique and merged
  const isDev = (n: string) => !n.startsWith('(') && !n.startsWith('host:');
  const mutual = (a: string, b: string) => pairHits.has(`${a}→${b}`) && pairHits.has(`${b}→${a}`);
  const devNames = new Set<string>();
  for (const { src, dst } of pairHits.values()) {
    if (isDev(src)) devNames.add(src);
    if (isDev(dst)) devNames.add(dst);
  }
  const adj = new Map<string, Set<string>>();
  for (const d of devNames) {
    adj.set(
      d,
      new Set([...devNames].filter((o) => o !== d && mutual(d, o))),
    );
  }
  const cliques: string[][] = [];
  const memberToClique = new Map<string, string>();
  const cliqueChips = new Map<string, Set<string>>();
  const claim = (cl: string[]) => {
    const id = `cl:${cl.join('|')}`;
    cl.forEach((m) => memberToClique.set(m, id));
    cliqueChips.set(id, new Set());
    cliques.push(cl);
  };
  // Connected components: fully connected graphs collapse wholesale into a clique; non-complete graphs greedily extract cliques of size >= 3 from each seed
  const seen = new Set<string>();
  for (const d of devNames) {
    if (seen.has(d) || !adj.get(d)!.size) continue;
    const comp: string[] = [];
    const stack = [d];
    while (stack.length) {
      const x = stack.pop()!;
      if (seen.has(x)) continue;
      seen.add(x);
      comp.push(x);
      for (const o of adj.get(x)!) if (!seen.has(o)) stack.push(o);
    }
    const full = comp.every((x) => adj.get(x)!.size === comp.length - 1);
    if (full && comp.length >= 3) {
      claim(comp.sort());
      continue;
    }
    const sorted = [...comp].sort((a, b) => adj.get(b)!.size - adj.get(a)!.size);
    for (const seed of sorted) {
      if (memberToClique.has(seed)) continue;
      const cl = [seed];
      for (const x of sorted) {
        if (x !== seed && !memberToClique.has(x) && cl.every((m) => mutual(m, x))) cl.push(x);
      }
      if (cl.length >= 3) claim(cl.sort());
    }
  }

  const plain = devices.filter((d) => !d.tags.length);
  const tagged = devices.filter((d) => d.tags.length);
  const deviceNodes: XYNode[] = devices
    .filter((d) => !memberToClique.has(d.name))
    .map((d) => {
      const inPlain = plain.includes(d);
      const x = inPlain ? COL_SRC_X : COL_RULE_X;
      const y = (inPlain ? plain.indexOf(d) : tagged.indexOf(d)) * 92 + 20;
      const data: DeviceData = {
        name: d.name,
        user: d.user,
        tags: d.tags,
        ip: d.ips[0] ?? '',
        inactive: !!focus && focus !== `dev:${d.name}`,
      };
      return {
        id: `dev:${d.name}`,
        type: 'device',
        position: layout[`dev:${d.name}`] ?? { x, y },
        data,
      };
    });

  const nid = (name: string) => memberToClique.get(name) ?? nodeId(name);
  // Endpoint remapping: clique-internal edges are dropped (chips folded into the clique tooltip), external edges merged and deduped per endpoint
  const merged = new Map<string, { source: string; target: string; chips: Set<string> }>();
  for (const { src, dst, chips } of pairHits.values()) {
    const s = nid(src);
    const t = nid(dst);
    if (s === t && s.startsWith('cl:')) {
      chips.forEach((c) => cliqueChips.get(s)?.add(c));
      continue;
    }
    const key = `${s}→${t}`;
    const m = merged.get(key) ?? { source: s, target: t, chips: new Set<string>() };
    chips.forEach((c) => m.chips.add(c));
    merged.set(key, m);
  }

  // Clique nodes go to the end of the device column to avoid overlapping kept nodes; chips can only be snapshotted after edge merging finishes
  const cliqueNodes: XYNode[] = cliques.map((cl, i) => {
    const id = `cl:${cl.join('|')}`;
    const data: CliqueData = {
      count: cl.length,
      members: cl,
      chips: [...(cliqueChips.get(id) ?? [])],
      inactive: !!focus && focus !== id,
    };
    return {
      id,
      type: 'clique',
      position: layout[id] ?? { x: COL_SRC_X, y: (plain.length + tagged.length + i) * 92 + 20 },
      data,
    };
  });

  const virtualNodes: XYNode[] = [...virtuals.entries()].map(([key, v], i) => {
    const data: VirtualData = {
      label: v.label,
      inactive: !!focus && focus !== `vx:${key}`,
    };
    return {
      id: `vx:${key}`,
      type: 'vx',
      position: layout[`vx:${key}`] ?? { x: COL_DST_X, y: i * 64 + 20 },
      data,
    };
  });

  let edges: XYEdge[] = [...merged.entries()].map(([key, m]) => ({
    id: `e:${key}`,
    source: m.source,
    target: m.target,
    sourceHandle: 'out',
    targetHandle: 'in',
    label: [...m.chips].join(' · '),
    data: {},
  }));
  if (focus) edges = edges.filter((e) => e.source === focus || e.target === focus);

  return { nodes: [...deviceNodes, ...cliqueNodes, ...virtualNodes], edges };
}
