import type { XYEdge, XYNode, XYPosition } from '../xyflow/types';
import {
  classifyAlias,
  isPortCapableProto,
  ruleId,
  resolveAlias,
  shortAlias,
  splitDst,
} from './alias';
import type { AclRule, AliasKind, GraphDevice, GraphPolicy, Sec } from './alias';

/**
 * Pure-function build of policy(JSON) -> graph nodes/edges. Shared by the ACL graph tab and the demo page;
 * layout coordinates are initial values only, dragged nodes are preserved via the layout passed in by the caller.
 *
 * Sections rendered as rule nodes: acls (merged by action+src+dst), ssh, grants, nodeAttrs,
 * autoApprovers (one node per route cidr / exitNode). Relationships that are not rules
 * (tagOwners owner -> tag, group membership user -> group) render as direct alias->alias edges.
 */

export type GraphMode = 'config' | 'device';

export const COL_SRC_X = 40;
export const COL_RULE_X = 430;

// Duplicate values would collide edge ids / chip keys: dedupe every alias list
const dd = (a: string[]): string[] => [...new Set(a)];
export const COL_DST_X = 830;
export const ROW_Y = 84;
export const RULE_Y = 118;

export interface AliasData {
  alias: string;
  aliasKind: AliasKind;
  devices: string[];
  /** Card placed on the canvas by the user (a tailnet-user reference, not written to the policy). Removed when connected to a rule. */
  placed?: boolean;
  /** Defined but not referenced by any rule */
  unused?: boolean;
  /** group members / tag owners (chips on the card) */
  chips: string[];
  /** host ip (hosts map), edited on the card for host aliases */
  ip: string;
}

export interface RuleData {
  /** Section the node belongs to; acl rules keep numeric `index` for the legacy edge/context-menu contract */
  sec: Sec;
  /** Stable key within the section (acl = repr index, ssh/grant/nodeattr = array index, aa = cidr / 'exitNode') */
  key: string;
  /** acl representative index (undefined for non-acl sections) */
  index: number;
  action: string;
  /** Explicitly configured protocol chip list; empty = unconfigured (shows an 'any' placeholder, storage default is any) */
  protos: string[];
  srcCount: number;
  dstCount: number;
  /** Whether the configured protocol supports ports (unconfigured = true); decides port editability for the whole group */
  portCapable: boolean;
  /** Explicitly configured protocols within the group (deduped); empty = unconfigured */
  portWarn: boolean;
  /** ssh users / grant ip / nodeattr attr (chips on the node) */
  chips: string[];
  /** grant app capability names */
  app: string[];
  /** grant via tags */
  via: string[];
}

export interface DeviceData {
  name: string;
  user: string | null;
  tags: string[];
  ip: string;
  inactive?: boolean;
  /** subnet routes advertised by the device (router band), key expiry / online state */
  routes: string[];
  online: boolean;
  /** capabilities granted by nodeAttrs targeting this device */
  caps: string[];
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
  /** nodeAttrs / autoApprovers badges of every member (the clique card shows them, same as device cards) */
  caps: string[];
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

/** One logical graph rule: merged acl group, ssh / grant / nodeAttr entry, or autoApprover route */
export interface SecEntry {
  sec: Sec;
  key: string;
  action: string;
  src: string[];
  /** acl dst entries keep their ports; the other sections are plain aliases */
  dst: string[];
  /** acl merge group (indices into policy.acls); undefined for the other sections */
  members?: number[];
  /** ssh users / grant ip / nodeAttr attr */
  chips: string[];
  app: string[];
  via: string[];
}

/** All sections flattened into graph rules, in the order the graph draws them */
export function sectionEntries(policy: GraphPolicy): SecEntry[] {
  const out: SecEntry[] = [];
  // View form loads grants[].ip as a joined string (single-value editable-select); split back so chips render per entry
  const norm = (v: unknown): string[] =>
    Array.isArray(v) ? (v as string[]) : typeof v === 'string' ? v.split(',').filter(Boolean) : [];
  // Duplicate values would collide the edge ids (edges are tracked by id): dedupe every list
  const dd = (a: string[]): string[] => [...new Set(a)];

  for (const g of groupRules(policy.acls ?? [])) {
    const r = (policy.acls ?? [])[g.repr]!;
    out.push({
      sec: 'acl',
      key: String(g.repr),
      action: r.action,
      src: dd(r.src ?? []),
      dst: dd(r.dst ?? []),
      members: g.members,
      chips: [
        ...new Set(
          g.members.map((mi) => (policy.acls ?? [])[mi]!.proto).filter((x): x is string => !!x),
        ),
      ],
      app: [],
      via: [],
    });
  }

  (policy.ssh ?? []).forEach((s, i) => {
    out.push({
      sec: 'ssh',
      key: String(i),
      action: s.action ?? 'accept',
      src: dd(s.src ?? []),
      dst: dd(s.dst ?? []),
      chips: dd(norm(s.users)),
      app: [],
      via: [],
    });
  });

  (policy.grants ?? []).forEach((g, i) => {
    out.push({
      sec: 'grant',
      key: String(i),
      action: 'grant',
      src: dd(g.src ?? []),
      dst: dd(g.dst ?? []),
      chips: dd(norm(g.ip)),
      app: dd(Object.keys(g.app ?? {})),
      via: dd(g.via ?? []),
    });
  });

  (policy.nodeAttrs ?? []).forEach((n, i) => {
    out.push({
      sec: 'nodeattr',
      key: String(i),
      action: 'attr',
      src: dd(n.target ?? []),
      dst: [],
      chips: dd(norm(n.attr)),
      app: [],
      via: [],
    });
  });

  const aa = policy.autoApprovers ?? {};
  for (const [cidr, approvers] of Object.entries(aa.routes ?? {})) {
    out.push({
      sec: 'aa',
      key: cidr,
      action: 'route',
      src: dd(approvers ?? []),
      dst: [cidr],
      chips: dd(norm(approvers)),
      app: [],
      via: [],
    });
  }
  if (aa.exitNode?.length) {
    out.push({
      sec: 'aa',
      key: 'exitNode',
      action: 'exit',
      src: dd(aa.exitNode),
      dst: ['exitNode'],
      chips: dd(aa.exitNode),
      app: [],
      via: [],
    });
  }

  return out;
}



// ------------------------------------------------------------------
// Config graph: alias -> rule -> alias, plus membership / ownership edges
// ------------------------------------------------------------------

export function buildConfigGraph(
  policy: GraphPolicy,
  devices: GraphDevice[],
  layout: Record<string, XYPosition>,
  placed: Record<string, XYPosition> = {},
): { nodes: XYNode[]; edges: XYEdge[] } {
  const entries = sectionEntries(policy);

  const aliasOrder: string[] = [];
  const seen = new Set<string>();
  // USER nodes have exactly one source: cards placed from the pane menu. Policy references to users
  // (rule src/dst, tag owners, group members) never materialise a user card on the canvas.
  const isUser = (alias: string) => classifyAlias(alias, policy) === 'user';
  const touch = (alias: string) => {
    if (seen.has(alias)) return;
    if (isUser(alias) && !placed[`al:${alias}`]) return;
    seen.add(alias);
    aliasOrder.push(alias);
  };

  const ruleDsts: { alias: string; ports?: string }[][] = entries.map((e) =>
    e.dst.map((d) => {
      const { alias, ports } = e.sec === 'acl' ? splitDst(d) : { alias: d, ports: undefined };
      touch(alias);
      return { alias, ports };
    }),
  );
  // src aliases (approver lists, nodeAttr targets, ...) need nodes too, otherwise their edges reference missing nodes
  for (const e of entries) for (const a of e.src) touch(a);

  // Defined aliases (groups / hosts / tagOwners) are drawn too, so newly created ones get feedback on the graph
  const referenced = new Set(seen);
  for (const g of Object.keys(policy.groups ?? {})) touch(g);
  for (const h of Object.keys(policy.hosts ?? {})) touch(h);
  for (const t of Object.keys(policy.tagOwners ?? {})) touch(t);

  // Cards placed on the canvas by the user (tailnet-user references awaiting a rule edge)
  for (const [id, pos] of Object.entries(placed)) {
    const alias = id.slice(3);
    if (!seen.has(alias)) touch(alias);
    if (!layout[id]) layout[id] = pos;
  }

  const srcCol = new Map<string, number>();
  const dstCol = new Map<string, number>();
  aliasOrder.forEach((a) => {
    const isSrc = entries.some((e) => e.src.includes(a));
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
      placed: !!placed[`al:${alias}`],
      chips: alias.startsWith('group:')
        ? dd(policy.groups?.[alias] ?? [])
        : alias.startsWith('tag:')
          ? dd(policy.tagOwners?.[alias] ?? [])
          : [],
      ip: policy.hosts?.[alias] ?? '',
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

  // 1:1 with upstream: one rule entry = one rule node; acl entries with the same action+src/dst auto-merge
  const hasPortFn = (rr: AclRule) =>
    (rr.dst ?? []).some((d) => {
      const pp = splitDst(d).ports;
      return !!pp && pp !== '*';
    });
  const ruleNodes: XYNode[] = entries.map((e, gi) => {
    const acl = e.sec === 'acl';
    const acls = policy.acls ?? [];
    const data: RuleData = {
      sec: e.sec,
      key: e.key,
      index: acl ? Number(e.key) : gi,
      action: e.action,
      protos: acl ? e.chips : [],
      srcCount: e.src.length,
      dstCount: e.dst.length,
      portCapable: acl
        ? e.chips.every((p) => isPortCapableProto(p))
        : false,
      portWarn: acl
        ? hasPortFn(acls[Number(e.key)]!) &&
          (e.members ?? []).some(
            (mi) => acls[mi]!.proto && !isPortCapableProto(acls[mi]!.proto),
          )
        : false,
      chips: acl ? [] : e.chips,
      app: e.app,
      via: e.via,
    };
    return {
      id: ruleId(e.sec, e.key),
      type: 'rule',
      position: layout[ruleId(e.sec, e.key)] ?? { x: COL_RULE_X, y: gi * RULE_Y + 20 },
      data,
    };
  });

  const edges: XYEdge[] = [];
  const edgeSeen = new Set<string>();
  for (const e of entries) {
    // acl edge ids keep the legacy `s:<repr>:<alias>` shape; other sections carry their section prefix
    const repr = e.sec === 'acl' ? Number(e.key) : -1;
    const eid = (dir: string, alias: string) =>
      e.sec === 'acl' ? `${dir}:${repr}:${alias}` : `${dir}:${e.sec}:${e.key}:${alias}`;
    // Members share the same src/dst (merge key), so edges only need to be built once per representative entry
    for (const a of e.src) {
      const id = eid('s', a);
      if (edgeSeen.has(id)) continue;
      edgeSeen.add(id);
      edges.push({
        id,
        source: `al:${a}`,
        target: ruleId(e.sec, e.key),
        sourceHandle: 'out',
        targetHandle: 'in',
        data: { dir: 'src', sec: e.sec, key: e.key, alias: a, rule: repr },
      });
    }
    ruleDsts[entries.indexOf(e)]!.forEach(({ alias, ports }) => {
      const id = eid('d', alias);
      if (edgeSeen.has(id)) return;
      edgeSeen.add(id);
      edges.push({
        id,
        source: ruleId(e.sec, e.key),
        target: `al:${alias}`,
        sourceHandle: 'out',
        targetHandle: 'in',
        label: ports,
        data: { dir: 'dst', sec: e.sec, key: e.key, alias, rule: repr },
      });
    });
  }

  // tagOwners: owner -> tag; groups: user -> group. These lines are pure display: the real data is the
  // owner/member chip inside the tag/group card. A line is drawn only when the referenced card is on
  // the canvas (a placed user card, or an existing group/tag node); no card, no line.
  for (const [tag, owners] of Object.entries(policy.tagOwners ?? {})) {
    for (const o of owners ?? []) {
      if (!seen.has(o)) continue;
      edges.push({
        id: `own:${tag}:${o}`,
        source: `al:${o}`,
        target: `al:${tag}`,
        sourceHandle: 'out',
        targetHandle: 'in',
        label: $localize`:@@app.acl-graph.edge-own:own`,
        animated: false,
        data: { dir: 'owner', sec: undefined, key: tag, alias: o, dashed: true, display: true },
      });
    }
  }
  for (const [group, members] of Object.entries(policy.groups ?? {})) {
    for (const m of members ?? []) {
      if (!seen.has(m)) continue;
      edges.push({
        id: `mem:${group}:${m}`,
        source: `al:${m}`,
        target: `al:${group}`,
        sourceHandle: 'out',
        targetHandle: 'in',
        label: $localize`:@@app.acl-graph.edge-member:member`,
        animated: false,
        data: { dir: 'member', sec: undefined, key: group, alias: m, dashed: true, display: true },
      });
    }
  }

  // Alias nodes added by the ownership pass above need positions too
  const extra = aliasNodes.length;
  const added = aliasOrder.slice(extra);
  const extraNodes: XYNode[] = added.map((alias, i) => {
    const aliasKind = classifyAlias(alias, policy);
    return {
      id: `al:${alias}`,
      type: 'alias',
      position: layout[`al:${alias}`] ?? { x: COL_SRC_X, y: (srcCol.size + i) * ROW_Y + 20 },
      data: {
        alias,
        aliasKind,
        devices: resolveAlias(alias, policy, devices),
        unused: !referenced.has(alias),
      },
    } satisfies XYNode;
  });

  return { nodes: [...aliasNodes, ...ruleNodes, ...extraNodes], edges };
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

  // acl + grant reachability (grants expand to the same src->dst pairs, annotated as grants)
  const reach: { sec: Sec; n: number; src: string[]; dst: string[]; ports?: string }[] = [];
  (policy.acls ?? []).forEach((r, i) =>
    reach.push({ sec: 'acl', n: i, src: r.src ?? [], dst: r.dst ?? [] }),
  );
  (policy.grants ?? []).forEach((g, i) =>
    reach.push({ sec: 'grant', n: i, src: g.src ?? [], dst: g.dst ?? [] }),
  );

  for (const r of reach) {
    for (const sAlias of r.src) {
      const srcs = resolveAlias(sAlias, policy, devices);
      for (const dRaw of r.dst) {
        const { alias, ports } = r.sec === 'acl' ? splitDst(dRaw) : { alias: dRaw, ports: undefined };
        const dsts = resolveAlias(alias, policy, devices);
        for (const s of srcs) {
          for (const d of dsts) {
            if (s === d) continue; // self-loops are meaningless, skip
            const key = `${s}→${d}`;
            const hit = pairHits.get(key) ?? { src: s, dst: d, chips: [] };
            const tag = r.sec === 'grant' ? `G#${r.n + 1}` : `#${r.n + 1}`;
            hit.chips.push(`${tag}·${shortAlias(sAlias)}${ports ? ' :' + ports : ''}`);
            pairHits.set(key, hit);
          }
        }
      }
    }
  }

  // ssh: src -> dst with the ssh user mapping as the label
  const sshHits = new Map<string, { src: string; dst: string; chips: Set<string> }>();
  const byName = new Map(devices.map((d) => [d.name, d]));
  (policy.ssh ?? []).forEach((s, i) => {
    for (const sAlias of s.src ?? []) {
      const srcs = resolveAlias(sAlias, policy, devices);
      for (const dAlias of s.dst ?? []) {
        // autogroup:self is per-node: dst = the src user's own devices, not a plain alias expansion
        const dsts: string[] =
          dAlias === 'autogroup:self'
            ? devices
                .filter((d) => d.user && srcs.some((x) => byName.get(x)?.user === d.user))
                .map((d) => d.name)
            : resolveAlias(dAlias, policy, devices);
        for (const src of srcs) {
          for (const dst of dsts) {
            if (src === dst) continue;
            const key = `${src}→${dst}`;
            const hit = sshHits.get(key) ?? { src, dst, chips: new Set<string>() };
            hit.chips.add(`ssh#${i + 1}·${(s.users ?? []).join(',')}`);
            sshHits.set(key, hit);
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

  // nodeAttrs / autoApprovers are per-device attributes, not edges: shown as badges on the device card
  const caps = new Map<string, Set<string>>();
  const addBadge = (name: string, badge: string) => {
    if (!byName.has(name)) return;
    const set = caps.get(name) ?? new Set<string>();
    set.add(badge);
    caps.set(name, set);
  };
  (policy.nodeAttrs ?? []).forEach((n) =>
    (n.target ?? []).forEach((t) =>
      resolveAlias(t, policy, devices).forEach((d) =>
        (n.attr ?? []).forEach((a) => addBadge(d, `⚡${a}`)),
      ),
    ),
  );
  const aa = policy.autoApprovers ?? {};
  for (const [cidr, approvers] of Object.entries(aa.routes ?? {}))
    (approvers ?? []).forEach((a) =>
      resolveAlias(a, policy, devices).forEach((d) => addBadge(d, `✅${cidr}`)),
    );
  (aa.exitNode ?? []).forEach((a) =>
    resolveAlias(a, policy, devices).forEach((d) => addBadge(d, $localize`:@@app.acl-graph.exit-badge:✅exit`)),
  );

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
        routes: d.routes,
        online: d.online,
        caps: [...(caps.get(d.name) ?? [])],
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
  const merged = new Map<string, { source: string; target: string; chips: Set<string>; ssh: boolean }>();
  const put = (source: string, target: string, chip: string, ssh: boolean) => {
    const key = `${source}→${target}${ssh ? '#ssh' : ''}`;
    const m = merged.get(key) ?? { source, target, chips: new Set<string>(), ssh };
    m.chips.add(chip);
    merged.set(key, m);
  };
  for (const { src, dst, chips } of pairHits.values()) {
    const s = nid(src);
    const t = nid(dst);
    if (s === t && s.startsWith('cl:')) {
      chips.forEach((c) => cliqueChips.get(s)?.add(c));
      continue;
    }
    chips.forEach((c) => put(s, t, c, false));
  }
  for (const { src, dst, chips } of sshHits.values()) {
    const s = nid(src);
    const t = nid(dst);
    if (s === t && s.startsWith('cl:')) {
      chips.forEach((c) => cliqueChips.get(s)?.add(c));
      continue;
    }
    chips.forEach((c) => put(s, t, c, true));
  }

  // Clique nodes go to the end of the device column to avoid overlapping kept nodes; chips can only be snapshotted after edge merging finishes
  const cliqueNodes: XYNode[] = cliques.map((cl, i) => {
    const id = `cl:${cl.join('|')}`;
    const data: CliqueData = {
      count: cl.length,
      members: cl,
      chips: [...(cliqueChips.get(id) ?? [])],
      caps: [...new Set(cl.flatMap((m) => [...(caps.get(m) ?? [])]))],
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
    animated: m.ssh,
    data: {},
  }));
  if (focus) edges = edges.filter((e) => e.source === focus || e.target === focus);

  return { nodes: [...deviceNodes, ...cliqueNodes, ...virtualNodes], edges };
}
