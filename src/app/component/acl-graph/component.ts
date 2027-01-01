import {
  ChangeDetectionStrategy,
  Component,
  computed,
  forwardRef,
  inject,
  signal,
  viewChild,
  effect,
  untracked,
} from '@angular/core';
import { NG_VALUE_ACCESSOR } from '@angular/forms';
import {
  CdkConnectedOverlay,
  CdkOverlayOrigin,
  type ConnectedPosition,
} from '@angular/cdk/overlay';
import { BaseControl } from '@piying/view-angular';
import * as v from 'valibot';
import { actions, setComponent } from '@piying/view-angular-core';
import { XyFlow, XyNodeTpl } from '../xyflow/xy-flow';
import { AclRuleNode } from './nodes/rule/component';
import { AclDeviceNode } from './nodes/device/component';
import { AclVxNode } from './nodes/vx/component';
import { AclAliasNode } from './nodes/alias/component';
import { AclCliqueNode } from './nodes/clique/component';
import type {
  XYConnection,
  XYContextEvent,
  XYEdge,
  XYEdgeChange,
  XYNode,
  XYNodeChange,
  XYPosition,
  XYViewport,
} from '../xyflow/types';
import { EdgeChangeset, NodeChangeset } from '@xyflow/system';
import { AclSourceService } from '../../service/acl-source.service';
import { DialogService } from '../../service/dialog.service';
import { ToastService } from '../../service/toast.service';
import {
  CAP_OPTIONS,
  SEC_KEY,
  checkPeriodField,
  chipValues,
  createSourceListDefine,
  ensureDstPort,
  ipCidrField,
  isIpOrCidr,
  isPortCapableProto,
  parseRuleId,
  portListField,
  ruleId,
  sourceOptions,
  splitDst,
  stripDstPorts,
} from '../../acl';
import type { AclRule, GraphDevice, GraphPolicy, PickerSources, Sec, SshRule } from '../../acl';
import { classifyAlias, resolveAlias } from './alias';
import {
  AliasData,
  CtxMenu,
  GraphMode,
  buildConfigGraph,
  buildDeviceGraph,
  groupAt,
  groupRules,
} from './graph';
import { PurePipe } from '@cyia/ngx-common/pipe';

/**
 * ACL graph tab (BaseControl): shares the same policy control with the View form / Editor Monaco.
 * - 🌐 Config graph: alias -> rule -> alias, connect / delete / right-click to edit rules
 * - 📱 Devices view: read-only, real reachability after expanding policy over real nodes
 */
@Component({
  selector: 'div[type=acl-graph]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    XyFlow,
    XyNodeTpl,
    AclRuleNode,
    AclDeviceNode,
    AclVxNode,
    AclAliasNode,
    AclCliqueNode,
    PurePipe,
    CdkOverlayOrigin,
    CdkConnectedOverlay,
  ],
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => AclGraphFCC), multi: true },
  ],
  // fill the tab-content column (the page flex chain gives the available height)
  styles: [
    `
      :host {
        display: block;
        height: 100%;
        min-height: 0;
      }
    `,
  ],
  templateUrl: './component.html',
})
export class AclGraphFCC extends BaseControl {
  readonly mode = signal<GraphMode>('config');
  readonly focused = signal<string | null>(null);
  /**
   * The view's single source of truth, exactly like a react/vue/svelte app owns its nodes array:
   * one nodes/edges array per graph mode, positions live ON the nodes (official contract — there
   * is no second place a position could live). Rebuilding after a policy change merges positions
   * back out of this array; a node that disappears forgets its position with it (react parity).
   * Switching modes just swaps which array the flow renders.
   */
  private readonly views = signal<
    Record<GraphMode, { nodes: XYNode[]; edges: XYEdge[]; vp: XYViewport | null }>
  >({
    config: { nodes: [], edges: [], vp: null },
    device: { nodes: [], edges: [], vp: null },
  });
  readonly nodes = computed(() => this.views()[this.mode()].nodes);
  readonly edges = computed(() => this.views()[this.mode()].edges);

  /* Official placement pattern (react: addNodes({ id, position, data })): new nodes enter the
   * array through an add change at the clicked point, position on the node itself; if the node
   * never materializes (unreferenced tag alias) the seed is dropped on the next rebuild. */
  readonly ctx = signal<CtxMenu | null>(null);

  /** User cards placed on the canvas from the pane menu (tailnet references, not written to the policy).
   * Session-only: they survive rebuilds, disappear on reload; a card connected into a rule drops out. */
  readonly placed = signal<Record<string, XYPosition>>({});
  /** Context menu is mounted via CDK overlay on a virtual origin at the viewport origin, placed at the click point with offsetX/Y; push keeps it inside the viewport near edges */
  readonly ctxPositions: ConnectedPosition[] = [
    { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'top' },
  ];

  private readonly flow = viewChild(XyFlow);
  private readonly aclSource = inject(AclSourceService);
  private readonly dialog = inject(DialogService);
  private readonly toast = inject(ToastService);

  readonly policy = computed<GraphPolicy>(() => (this.value$() ?? {}) as GraphPolicy);
  readonly rules = computed<AclRule[]>(() => this.policy().acls ?? []);

  /** ListNodes -> graph devices (with user/tags/ips for alias expansion) */
  private readonly devices = computed<GraphDevice[]>(() =>
    this.aclSource.getNodeList$.value().map((n) => {
      const u = n.user as unknown;
      const rawUser =
        typeof u === 'string' ? u : ((u as { name?: string } | undefined)?.name ?? '');
      const tags = (n.tags ?? []).filter((t) => t.startsWith('tag:'));
      // v0.29 Tags-as-identity: tagged nodes show user as tagged-devices, trust tags instead
      const taggedNode = tags.length > 0 || rawUser.startsWith('tag:');
      const name = n.givenName || n.name || `node-${n.id}`;
      return {
        name,
        user:
          taggedNode || !rawUser || rawUser === 'tagged-devices' ? null : rawUser.replace(/@$/, ''),
        tags,
        ips: n.ipAddresses ?? [],
        routes: n.subnetRoutes ?? n.approvedRoutes ?? [],
        online: n.online ?? true,
      };
    }),
  );

  constructor() {
    super();
    effect(() => this.build());
  }

  // ---------------- Graph building ----------------

  private build(): void {
    const mode = this.mode();
    // untracked: drag writes positions into `views` via the change protocol; rebuilding on every
    // drag frame would be wrong. Rebuild only happens on policy/devices/focus/mode changes.
    const view = untracked(() => this.views()[mode]);
    // Positions merge back from the per-mode nodes array (official rebuild pattern); a placement
    // seed added via add change earlier in this task is part of that array, so it wins naturally.
    const knownPos: Record<string, XYPosition> = Object.fromEntries(
      view.nodes.map((n) => [n.id, n.position] as const),
    );
    const graph =
      mode === 'device'
        ? buildDeviceGraph(this.policy(), this.devices(), this.focused(), knownPos)
        : buildConfigGraph(this.policy(), this.devices(), knownPos, this.placed());
    this.views.update((s) => ({
      ...s,
      [mode]: { ...s[mode], nodes: graph.nodes, edges: graph.edges },
    }));
  }

  // ---------------- Write back to the policy control ----------------

  private setAcls(acls: AclRule[]): void {
    // Dst default ports are filled in on write (dst must carry ":port" — backend hard rule), so data passed on tab switch is already valid with defaults
    for (const r of acls) if (r.dst) r.dst = r.dst.map(ensureDstPort);
    const cur = structuredClone((this.value$() ?? {}) as GraphPolicy);
    cur.acls = acls;
    this.valueAndTouchedChange(cur);
  }


  /** Write several sections at once (an edge delete can touch acl + ssh + tagOwners in one change) */
  private writeSections(sections: Partial<GraphPolicy>): void {
    const cur = structuredClone((this.value$() ?? {}) as GraphPolicy) as Record<string, any>;
    for (const [k, v] of Object.entries(sections)) cur[k] = v;
    this.valueAndTouchedChange(cur);
  }

  // ---------------- Mode / focus ----------------

  setMode(m: GraphMode): void {
    if (this.mode() === m) return;
    const flow = this.flow();
    const leaving = this.mode();
    // remember the viewport the user was looking at in the mode we are leaving
    const vp = flow?.store.viewport() ?? null;
    this.views.update((s) => ({ ...s, [leaving]: { ...s[leaving], vp } }));
    this.mode.set(m);
    this.focused.set(null);
    // Each mode owns its nodes array + viewport; switching swaps which array the flow renders.
    // Restoring the viewport does not depend on measurement; fitting does, so XyFlow queues it
    // until the new nodes are measured.
    const target = this.views()[m].vp;
    if (flow) {
      if (target) queueMicrotask(() => flow.store.setViewport(target));
      // queueFit (not fitView): the [nodes] input effect swaps the array later this tick; an eager fit
      // would consume the request against the mode we are leaving
      else flow.queueFit();
    }
  }

  setFocus(id?: string): void {
    if (!id) return;
    this.focused.set(id);
    this.closeCtx();
  }

  clearFocus(): void {
    this.focused.set(null);
    this.closeCtx();
  }

  onNodeClick(n: XYNode): void {
    if (this.mode() !== 'device') return;
    if (n.type !== 'device' && n.type !== 'clique') return;
    this.focused.update((f) => (f === n.id ? null : n.id));
  }

  fit(): void {
    void this.flow()?.fitView();
    this.closeCtx();
  }

  displayId(id: string): string {
    return id.replace(/^(dev|vx):/, '');
  }

  // ---------------- Graph interaction ----------------

  /** Change protocol from XyFlow (react: onNodesChange + applyNodeChanges in a controlled flow).
   * The change IS the position write — positions live on the node, there is nothing else to sync. */
  onNodesChange(changes: XYNodeChange[]): void {
    const mode = this.mode();
    this.views.update((s) => ({
      ...s,
      [mode]: { ...s[mode], nodes: new NodeChangeset<XYNode>(changes).applyTo(s[mode].nodes) },
    }));
  }

  /** Edge removal carries the ACL / ssh / grant / nodeAttrs / autoApprovers / tagOwners / group semantics; everything else (select etc) just updates the view */
  onEdgesChange(changes: XYEdgeChange[]): void {
    const mode = this.mode();
    const removedIds = new Set(changes.flatMap((c) => (c.type === 'remove' ? [c.id] : [])));
    if (removedIds.size) this.removeEdges(this.edges().filter((e) => removedIds.has(e.id)));
    this.views.update((s) => ({
      ...s,
      [mode]: { ...s[mode], edges: new EdgeChangeset<XYEdge>(changes).applyTo(s[mode].edges) },
    }));
  }

  removeEdges(deleted: XYEdge[]): void {
    for (const e of deleted) {
      // display lines (tagOwners / groups) carry no data and have no context menu, so they never reach here
      if (e.data['display']) continue;
      const dir = e.data['dir'] as string;
      const alias = e.data['alias'] as string;
      const sec = e.data['sec'] as Sec | undefined;
      const key = String(e.data['key'] ?? '');
      if (sec) this.removeAlias({ sec, key }, dir as 'src' | 'dst', alias);
    }
  }
  readonly isValidConnection = (c: XYConnection): boolean => {
    if (this.mode() === 'device') return false;
    if (!c.target) return false;
    const fromRule = !!parseRuleId(c.source);
    const toRule = !!parseRuleId(c.target);
    if (fromRule && toRule) return false;
    if (!fromRule && !toRule) return c.source !== c.target;
    // nodeAttrs targets and autoApprover approvers are src-side only; grants / ssh / acls connect both ways
    const rule = (fromRule ? c.source : c.target) as string;
    const aliasSide = fromRule ? c.target : c.source;
    if (!aliasSide.startsWith('al:')) return false;
    if (rule.startsWith('na:') && fromRule) return false;
    if (rule.startsWith('aa:') && fromRule) return false;
    return true;
  };

  onConnect(c: XYConnection): void {
    const srcRule = parseRuleId(c.source);
    const dstRule = parseRuleId(c.target);
    if (srcRule && c.target.startsWith('al:')) this.addAlias(srcRule, 'dst', c.target.slice(3));
    else if (dstRule && c.source.startsWith('al:')) this.addAlias(dstRule, 'src', c.source.slice(3));
    else if (!srcRule && c.target.startsWith('al:')) {
      const acls = structuredClone(this.rules());
      acls.push({
        action: 'accept',
        src: [c.source.slice(3)],
        dst: [ensureDstPort(c.target.slice(3))],
      });
      this.setAcls(acls);
    }
  }

  /** Edge add/remove applies to every member of a merged acl group (otherwise the group splits apart) */
  private addAlias(rule: { sec: Sec; key: string }, dir: 'src' | 'dst', alias: string): void {
    const p = structuredClone(this.policy()) as Record<string, any>;
    const secKey = SEC_KEY[rule.sec];
    if (rule.sec === 'aa') {
      const aa: Record<string, any> = p['autoApprovers'] ?? {};
      const list: string[] =
        rule.key === 'exitNode' ? (aa['exitNode'] ??= []) : ((aa['routes'] ??= {})[rule.key] ??= []);
      if (!list.includes(alias)) list.push(alias);
      p['autoApprovers'] = aa;
      this.valueAndTouchedChange(p);
      return;
    }
    const arr = (p[secKey] ?? []) as Record<string, any>[];
    const targets =
      rule.sec === 'acl'
        ? groupAt(arr as AclRule[], Number(rule.key)).map((i) => arr[i]!)
        : [arr[Number(rule.key)]!];
    for (const t of targets) {
      const key = dir === 'src' && rule.sec === 'nodeattr' ? 'target' : dir;
      const list = (t[key] ??= []) as string[];
      // acl dst entries carry ports; new entries auto-get the default port * (editable afterwards)
      const val = rule.sec === 'acl' && dir === 'dst' ? ensureDstPort(alias) : alias;
      if (!list.some((d) => splitDst(d).alias === alias)) list.push(val);
    }
    this.writeSections({ [secKey]: arr } as Partial<GraphPolicy>);
  }

  private removeAlias(rule: { sec: Sec; key: string }, dir: 'src' | 'dst', alias: string): void {
    const p = structuredClone(this.policy()) as Record<string, any>;
    const secKey = SEC_KEY[rule.sec];
    if (rule.sec === 'aa') {
      const aa: Record<string, any> = p['autoApprovers'] ?? {};
      if (rule.key === 'exitNode')
        aa['exitNode'] = (aa['exitNode'] ?? []).filter((x: string) => x !== alias);
      else {
        const routes = (aa['routes'] ?? {}) as Record<string, string[]>;
        const l = (routes[rule.key] ?? []).filter((x: string) => x !== alias);
        if (l.length) routes[rule.key] = l;
        else delete routes[rule.key];
        aa['routes'] = routes;
      }
      p['autoApprovers'] = aa;
      this.valueAndTouchedChange(p);
      return;
    }
    const arr = (p[secKey] ?? []) as Record<string, any>[];
    const targets =
      rule.sec === 'acl'
        ? groupAt(arr as AclRule[], Number(rule.key)).map((i) => arr[i]!)
        : [arr[Number(rule.key)]!];
    for (const t of targets) {
      const key = dir === 'src' && rule.sec === 'nodeattr' ? 'target' : dir;
      t[key] = ((t[key] ?? []) as string[]).filter((d) => splitDst(d).alias !== alias);
    }
    if (rule.sec === 'acl') p['acls'] = arr.filter((r) => r['src']?.length || r['dst']?.length);
    this.writeSections(p as Partial<GraphPolicy>);
  }

  private ctxFlowPos(): XYPosition | null {
    const c = this.ctx();
    const flow = this.flow();
    if (!c || !flow || c.kind !== 'pane') return null;
    return flow.screenToFlow(c.x, c.y);
  }

  addRule(): void {
    const p = this.ctxFlowPos();
    // 新条目追加在末尾；若与已有空规则合并（同 key）则节点沿用旧 repr 位置，这里的占位条目下次重建被自然丢弃
    if (p)
      this.onNodesChange([
        { id: `rule:${this.rules().length}`, type: 'add', item: { id: `rule:${this.rules().length}`, type: 'placeholder', position: p, data: {} } },
      ]);
    const acls = structuredClone(this.rules());
    acls.push({ action: 'accept', src: [], dst: [] });
    this.setAcls(acls);
    this.closeCtx();
  }

  // ---------------- Context menu ----------------

  openNodeCtx(ev: XYContextEvent): void {
    const node = ev.node!;
    this.ctx.set({
      x: ev.x,
      y: ev.y,
      kind: node.type as CtxMenu['kind'],
      nodeId: node.id,
      alias: (node.data as AliasData).alias,
    });
  }

  openEdgeCtx(ev: XYContextEvent): void {
    if (this.mode() === 'device') return;
    // ownership / membership lines are pure display, nothing to do on them
    if (ev.edge?.data['display']) return;
    this.ctx.set({ x: ev.x, y: ev.y, kind: 'edge', edge: ev.edge });
  }

  openPaneCtx(ev: XYContextEvent): void {
    this.ctx.set({ x: ev.x, y: ev.y, kind: 'pane' });
  }

  closeCtx(): void {
    this.ctx.set(null);
  }

  // ---------------- Rule editing ----------------

  /** The same picker snapshot the form builds from: users / defined groups / device tags / hosts / ip+routes */
  private pickerSources(): PickerSources {
    const policy = this.policy();
    return {
      users: this.aclSource.user$
        .value()
        .map((u) => u.name ?? '')
        // v0.29 tagged-devices pseudo user (tag:xxx) cannot be a group/tagOwner member, backend rejects it
        .filter((u) => !!u && u !== 'tagged-devices' && !u.startsWith('tag:')),
      groups: Object.keys(policy.groups ?? {}),
      tags: [...new Set(this.devices().flatMap((d) => d.tags))],
      hosts: Object.entries(policy.hosts ?? {}) as [string, string][],
      cidrs: [
        ...new Set(
          this.devices().flatMap((d) => [...d.ips, ...d.routes]).filter((x): x is string => !!x),
        ),
      ],
    };
  }

  /** Selectable protocol names when no protocol is configured (custom protocol numbers go through freeText input) */
  protected readonly edgeRuleIndex = (e?: XYEdge | null): number | null => {
    const i = e?.data?.['rule'];
    // -1 marks "not an acl rule" (ssh / grant / nodeAttr / autoApprover edges have no acl entry index)
    return typeof i === 'number' && i >= 0 ? i : null;
  };

  /** Rule node id -> section + key, for the copy / delete menu items on every section */
  protected readonly secParts = (id: string): { sec: Sec; key: string } =>
    parseRuleId(id) ?? { sec: 'acl', key: '0' };

  protected readonly edgeSide = (e?: XYEdge | null): string | null => {
    const d = e?.data?.['dir'];
    return typeof d === 'string' ? d : null;
  };

  /** Only acl dst edges carry ports (Grant ports live in ip, SSH/route/exit edges have none) */
  protected readonly edgeSec = (e?: XYEdge | null): string | null => {
    const s = e?.data?.['sec'];
    return typeof s === 'string' ? s : null;
  };

  /** Received via ngModelChange (addable only when no protocol configured; swapping protocol = delete first, then add): protocol written to the group's leading entry;
   * non-port protocols normalize group dst ports to * (backend hard rule) */
  addRuleProto(repr: number, p: string): void {
    const acls = structuredClone(this.rules());
    const members = groupAt(acls, repr);
    acls[members[0]!]!.proto = p;
    if (!isPortCapableProto(p)) {
      let stripped = false;
      for (const m of members)
        for (const d of acls[m]!.dst) {
          const ports = splitDst(d).ports;
          if (ports && ports !== '*') stripped = true;
        }
      if (stripped) {
        // backend hard rule: dst must keep an explicit port; ports stripped to * for non-port protocols
        for (const m of members) acls[m]!.dst = stripDstPorts(acls[m]!.dst);
        this.toast.add(
          $localize`:@@app.acl-graph.proto-no-port:⚠️ protocol ${p} doesn't support ports, rule ports normalized to *:proto:`,
        );
      }
    }
    this.setAcls(acls);
  }

  /** Remove protocol chip: clears proto back to unconfigured (any placeholder reappears, can add again); swapping protocol = delete first, then add */
  removeRuleProto(repr: number, p: string): void {
    const acls = structuredClone(this.rules());
    const i = groupAt(acls, repr).find((m) => acls[m]!.proto === p)!;
    delete acls[i]!.proto;
    this.setAcls(acls);
  }

  copyRule(index: number): void {
    this.closeCtx();
    const acls = structuredClone(this.rules());
    const r = acls[index];
    if (!r) return;
    acls.splice(index + 1, 0, structuredClone(r));
    this.setAcls(acls);
    this.toast.add($localize`:@@app.acl-graph.rule-copied:📋 rule copied, edges kept; just edit proto/ports`);
  }

  /** Delete the whole logical rule (all members of the merged group) */
  deleteRule(repr: number): void {
    this.closeCtx();
    const acls = structuredClone(this.rules());
    for (const i of groupAt(acls, repr).sort((a, b) => b - a)) acls.splice(i, 1);
    this.setAcls(acls);
  }

  deleteEdge(edge: XYEdge): void {
    this.closeCtx();
    this.removeEdges([edge]);
  }

  async copyDevices(alias: string | undefined): Promise<void> {
    this.closeCtx();
    if (!alias) return;
    const list = resolveAlias(alias, this.policy(), this.devices());
    this.writeList(
      list,
      $localize`:@@app.acl-graph.devices-copied:📋 copied ${list.length} devices expanded from ${alias}:count:alias:`,
      `${alias} → ${list.join(', ')}`,
    );
  }

  private async writeList(list: string[], okMsg: string, fallback: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(list.join('\n'));
      this.toast.add(okMsg, { type: 'success' });
    } catch {
      this.toast.add(fallback, { type: 'info' });
    }
  }

  // ---------------- Alias definitions (unreferenced feedback / delete definition) ----------------

  /** Arrow property + template explicitly passes policy (PurePipe arg): policy changes → arg identity changes → cache invalidates and recomputes */
  protected readonly hasDefinition = (alias: string | undefined, p: GraphPolicy): boolean => {
    if (!alias) return false;
    switch (classifyAlias(alias, p)) {
      case 'host':
        return !!p.hosts && alias in p.hosts;
      case 'group':
        return !!p.groups && alias in p.groups;
      case 'tag':
        return !!p.tagOwners && alias in p.tagOwners;
      default:
        return false;
    }
  };

  deleteAliasDef(alias?: string): void {
    this.closeCtx();
    if (!alias) return;
    const cur = structuredClone((this.value$() ?? {}) as GraphPolicy) as Record<string, any>;
    const sec = { host: 'hosts', group: 'groups', tag: 'tagOwners' } as const;
    const key = sec[classifyAlias(alias, this.policy()) as keyof typeof sec];
    if (!key || !cur[key]?.[alias]) {
      this.toast.add(
        $localize`:@@app.acl-graph.no-definition:ℹ️ this alias has no standalone definition to delete`,
        { type: 'info' },
      );
      return;
    }
    delete cur[key][alias];
    this.valueAndTouchedChange(cur);
    this.toast.add($localize`:@@app.acl-graph.def-deleted:🗑 deleted definition ${alias}:alias:`, {
      type: 'success',
    });
  }

  protected readonly portCapableByRule = computed<Record<number, boolean>>(() => {
    const acls = this.rules();
    const map: Record<number, boolean> = {};
    for (const g of groupRules(acls)) {
      const lead = g.members.find((m) => acls[m]!.proto);
      const capable = lead === undefined || isPortCapableProto(acls[lead]!.proto);
      for (const m of g.members) map[m] = capable;
    }
    return map;
  });

  /** A dst entry carries ports beyond the edge itself (e.g. tag:web:80,443); that part cannot be drawn as an edge, so edit it via a dialog.
   * Changes apply to every member of the merged group, otherwise the group splits apart (consistent with edge add/remove) */
  editDstPort(edge: XYEdge): void {
    this.closeCtx();
    const i = Number(edge.data?.['rule']);
    const alias = String(edge.data?.['alias'] ?? '');
    const rule = this.rules()[i];
    if (!rule || !alias || this.portCapableByRule()[i] === false) return;
    const entry = (rule.dst ?? []).find((d) => splitDst(d).alias === alias);
    const cur = entry ? (splitDst(entry).ports ?? '') : '';
    this.dialog
      .openDialog({
        title: $localize`:@@app.acl-graph.set-ports-title:🔌 Set ports ${alias}:alias:`,
        value: { port: cur },
        schema: v.object({
          port: v.optional(portListField()),
        }),
        applyValue: async (val: any) => {
          const acls = structuredClone(this.rules());
          const port = String(val.port ?? '').trim() || '*';
          for (const m of groupAt(acls, i)) {
            const r = acls[m];
            if (!r) continue;
            r.dst = (r.dst ?? []).map((d) =>
              splitDst(d).alias === alias ? `${alias}:${port}` : d,
            );
          }
          this.setAcls(acls);
          return true;
        },
      })
      .closed.subscribe(
        (r) => r && this.toast.add($localize`:@@app.acl-graph.ports-updated:🔌 ports updated`, { type: 'success' }),
      );
  }

  /** Chips beyond src/dst (ssh users, grant ip / app / via, nodeAttr attr) live on the rule card; src/dst stay graph edges */
  private secField(sec: Sec): string {
    return { acl: 'dst', ssh: 'users', grant: 'ip', nodeattr: 'attr', aa: 'exitNode' }[sec];
  }

  addChip(sec: Sec, key: string, chip: string, field?: 'app' | 'via' | 'ip'): void {
    // autoApprovers is a record (cidr -> approvers), not an array: write by key
    if (sec === 'aa') {
      const p = structuredClone(this.policy()) as Record<string, any>;
      const aa = (p['autoApprovers'] ??= {}) as Record<string, any>;
      const list = key === 'exitNode' ? ((aa['exitNode'] ??= []) as string[]) : ((aa['routes'] ??= {})[key] ??= []) as string[];
      if (!list.includes(chip)) list.push(chip);
      p['autoApprovers'] = aa;
      this.writeSections({ autoApprovers: aa } as Partial<GraphPolicy>);
      return;
    }
    // Value shape decides the field: cap name -> grant app, tag: -> grant via, everything else -> the section's own chip list
    if (sec === 'grant' && !field) field = CAP_OPTIONS.includes(chip) || chip.includes('/') ? 'app' : chip.startsWith('tag:') ? 'via' : 'ip';
    const p = structuredClone(this.policy()) as Record<string, any>;
    const secKey = SEC_KEY[sec];
    const arr = (p[secKey] ?? []) as Record<string, any>[];
    const item = arr[Number(key)];
    if (!item) return;
    if (field === 'app') item['app'] = { ...(item['app'] ?? {}), [chip]: [] };
    else if (field === 'via') {
      const via = (item['via'] ??= []) as string[];
      if (!via.includes(chip)) via.push(chip);
    } else {
      const list = (item[this.secField(sec)] ??= []) as string[];
      if (!list.includes(chip)) list.push(chip);
    }
    this.writeSections({ [secKey]: arr } as Partial<GraphPolicy>);
  }

  removeChip(sec: Sec, key: string, chip: string, field?: 'chips' | 'app' | 'via'): void {
    const p = structuredClone(this.policy()) as Record<string, any>;
    const secKey = SEC_KEY[sec];
    // autoApprovers record: filter by key, empty routes entry deletes the cidr
    if (sec === 'aa') {
      const aa = (p['autoApprovers'] ?? {}) as Record<string, any>;
      if (key === 'exitNode') aa['exitNode'] = (aa['exitNode'] ?? []).filter((x: string) => x !== chip);
      else {
        const routes = (aa['routes'] ?? {}) as Record<string, string[]>;
        const l = (routes[key] ?? []).filter((x: string) => x !== chip);
        if (l.length) routes[key] = l;
        else delete routes[key];
        aa['routes'] = routes;
      }
      p['autoApprovers'] = aa;
      this.writeSections({ autoApprovers: aa } as Partial<GraphPolicy>);
      return;
    }
    const arr = (p[secKey] ?? []) as Record<string, any>[];
    const item = arr[Number(key)];
    if (!item) return;
    if (field === 'app') delete item['app']![chip];
    else if (field === 'via')
      item['via'] = (item['via'] ?? []).filter((x: string) => x !== chip);
    else item[this.secField(sec)] = (item[this.secField(sec)] ?? []).filter((x: string) => x !== chip);
    this.writeSections({ [secKey]: arr } as Partial<GraphPolicy>);
  }

  /** New entry for a section, appended to the array; the placeholder node seed follows the pane click point */
  addSectionRule(sec: Sec): void {
    const p = this.ctxFlowPos();
    const cur = structuredClone(this.policy()) as Record<string, any>;
    const secKey = SEC_KEY[sec];
    const arr = (cur[secKey] ??= []) as Record<string, any>[];
    const key = String(arr.length);
    if (sec === 'ssh') arr.push({ action: 'accept', src: [], dst: [], users: [] } satisfies SshRule);
    if (sec === 'grant') arr.push({ src: [], dst: [], ip: ['*'] });
    if (sec === 'nodeattr') arr.push({ target: [], attr: [] });
    if (p)
      this.onNodesChange([
        { id: ruleId(sec, key), type: 'add', item: { id: ruleId(sec, key), type: 'placeholder', position: p, data: {} } },
      ]);
    this.writeSections({ [secKey]: arr } as Partial<GraphPolicy>);
    this.closeCtx();
  }

  copySec(sec: Sec, key: string): void {
    this.closeCtx();
    const cur = structuredClone(this.policy()) as Record<string, any>;
    const secKey = SEC_KEY[sec];
    const arr = (cur[secKey] ?? []) as Record<string, any>[];
    const item = arr[Number(key)];
    if (!item) return;
    arr.splice(Number(key) + 1, 0, structuredClone(item));
    this.writeSections({ [secKey]: arr } as Partial<GraphPolicy>);
    this.toast.add($localize`:@@app.acl-graph.sec-copied:📋 ${sec} entry copied:section:`);
  }

  deleteSec(sec: Sec, key: string): void {
    this.closeCtx();
    const cur = structuredClone(this.policy()) as Record<string, any>;
    const secKey = SEC_KEY[sec];
    if (sec === 'aa') {
      const aa: Record<string, any> = cur['autoApprovers'] ?? {};
      if (key === 'exitNode') delete aa['exitNode'];
      else delete (aa['routes'] ?? {})[key];
      cur['autoApprovers'] = aa;
      this.valueAndTouchedChange(cur);
      return;
    }
    const arr = (cur[secKey] ?? []) as Record<string, any>[];
    arr.splice(Number(key), 1);
    this.writeSections({ [secKey]: arr } as Partial<GraphPolicy>);
  }

  /** ssh action toggle (accept / check), and checkPeriod for check rules */
  setSshAction(key: string, action: string): void {
    const cur = structuredClone(this.policy()) as Record<string, any>;
    const ssh = (cur['ssh'] ?? []) as Record<string, any>[];
    ssh[Number(key)]!['action'] = action;
    this.writeSections({ ssh } as Partial<GraphPolicy>);
  }

  editSshPeriod(key: string): void {
    this.closeCtx();
    const ssh = (this.policy().ssh ?? []) as SshRule[];
    const cur = ssh[Number(key)]?.checkPeriod ?? '';
    this.dialog
      .openDialog({
        title: $localize`:@@app.acl-graph.check-period-title:⏱ checkPeriod (ssh rule)`,
        value: { period: cur },
        schema: v.object({
          period: v.optional(checkPeriodField()),
        }),
        applyValue: async (val: any) => {
          const p = structuredClone(this.policy()) as Record<string, any>;
          const ssh = (p['ssh'] ?? []) as Record<string, any>[];
          const item = ssh[Number(key)];
          if (!item) return false;
          const x = String(val['period'] ?? '').trim();
          if (x) item['checkPeriod'] = x;
          else delete item['checkPeriod'];
          this.writeSections({ ssh } as Partial<GraphPolicy>);
          return true;
        },
      })
      .closed.subscribe(
        (r) =>
          r && this.toast.add($localize`:@@app.acl-graph.check-period-updated:⏱ checkPeriod updated`, { type: 'success' }),
      );
  }

  /** Options the chip picker offers per section, from the shared picker definition of each position */
  readonly chipOptions = computed<Record<Sec, string[]>>(() => {
    const s = this.pickerSources();
    return {
      acl: [],
      ssh: chipValues('ssh-users', s),
      grant: [...chipValues('grant-ip', s), ...chipValues('grant-app', s), ...chipValues('grant-via', s)],
      nodeattr: chipValues('grant-app', s),
      aa: chipValues('approver', s),
    };
  });

  /** Cidr suggestions for the route-approval cidr editor: existing route keys + device cidrs */
  readonly cidrOptions = computed<string[]>(() => {
    const routes = (this.policy()['autoApprovers']?.routes ?? {}) as Record<string, string[]>;
    return [...new Set([...Object.keys(routes), ...this.pickerSources().cidrs])];
  });

  /** Alias card add suggestions: group members are users, tag owners add groups/tags */
  readonly aliasChipOptions = computed<Record<'group' | 'tag', string[]>>(() => {
    const s = this.pickerSources();
    return { group: chipValues('group-member', s), tag: chipValues('tagowner', s) };
  });

  /** Host card ip suggestions: existing host ips + device cidrs */
  readonly aliasIpOptions = computed<string[]>(() => {
    const hosts = Object.values(this.policy().hosts ?? {});
    return [...new Set([...hosts, ...this.pickerSources().cidrs])];
  });

  /** Add a group member / tag owner on the card: write groups[alias] / tagOwners[alias] */
  addAliasChip(alias: string, chip: string): void {
    const section = alias.startsWith('group:') ? 'groups' : 'tagOwners';
    const cur = (this.policy() as Record<string, any>)[section] ?? {};
    const list = (cur[alias] ?? []) as string[];
    if (!list.includes(chip)) this.setPolicySection(section, alias, [...list, chip]);
  }

  /** Remove a group member / tag owner; an emptied entry deletes the key */
  removeAliasChip(alias: string, chip: string): void {
    const section = alias.startsWith('group:') ? 'groups' : 'tagOwners';
    const p = structuredClone((this.value$() ?? {}) as GraphPolicy) as Record<string, any>;
    const rec = (p[section] ?? {}) as Record<string, string[]>;
    const list = (rec[alias] ?? []).filter((x: string) => x !== chip);
    if (list.length) rec[alias] = list;
    else delete rec[alias];
    this.valueAndTouchedChange(p);
  }

  /** Change a host alias ip on the card */
  setAliasIp(alias: string, ip: string): void {
    const next = String(ip ?? '').trim();
    if (!next) return;
    if (!isIpOrCidr(next)) {
      this.toast.add(
        $localize`:@@app.acl-graph.host-ip-invalid:⚠️ host ip must be an IPv4/IPv6 address or CIDR`,
      );
      return;
    }
    this.setPolicySection('hosts', alias, next);
    this.toast.add(
      $localize`:@@app.acl-graph.host-ip-set:🌐 host ${alias} → ${next}:alias:ip:`,
    );
  }

  /** Rename a route approval cidr: move the approver list to the new key (merged with an existing entry), delete the old key */
  editRouteCidr(oldCidr: string, cidr: string): void {
    const next = String(cidr ?? '').trim();
    if (!next || next === oldCidr) return;
    if (!isIpOrCidr(next)) {
      this.toast.add(
        $localize`:@@app.acl-graph.route-cidr-invalid:⚠️ route cidr must be an IPv4/IPv6 address or CIDR`,
      );
      return;
    }
    const p = structuredClone(this.policy()) as Record<string, any>;
    const aa = (p['autoApprovers'] ?? {}) as Record<string, any>;
    const routes = (aa['routes'] ?? {}) as Record<string, string[]>;
    const moved = routes[oldCidr] ?? [];
    routes[next] = [...new Set([...(routes[next] ?? []), ...moved])];
    delete routes[oldCidr];
    aa['routes'] = routes;
    p['autoApprovers'] = aa;
    this.writeSections({ autoApprovers: aa } as Partial<GraphPolicy>);
    this.toast.add(
      $localize`:@@app.acl-graph.route-cidr-moved:🧭 route cidr ${oldCidr} → ${next}:old:new:`,
    );
  }

  /** Route approval (autoApprovers.routes) creation: cidr + approver aliases */
  createRouteApproval(): void {
    const p = this.ctxFlowPos();
    this.closeCtx();
    this.dialog
      .openDialog({
        title: $localize`:@@app.acl-graph.route-approval-title:✅ Route auto-approval (autoApprovers.routes)`,
        value: { cidr: '10.0.0.0/24', approvers: [] },
        schema: v.object({
          cidr: v.pipe(ipCidrField(), v.title($localize`:@@app.validation.route-cidr:route cidr`)),
          approvers: this.membersField('tagowner'),
        }),
        applyValue: async (val: any) => {
          const cur = structuredClone(this.policy()) as Record<string, any>;
          const aa: Record<string, any> = cur['autoApprovers'] ?? {};
          aa['routes'] = { ...(aa['routes'] ?? {}), [val['cidr']]: val['approvers'] ?? [] };
          cur['autoApprovers'] = aa;
          if (p)
            this.onNodesChange([
              { id: `aa:${val['cidr']}`, type: 'add', item: { id: `aa:${val['cidr']}`, type: 'placeholder', position: p, data: {} } },
            ]);
          this.valueAndTouchedChange(cur);
          return true;
        },
      })
      .closed.subscribe(
        (r) => r && this.toast.add($localize`:@@app.acl-graph.route-approval-set:✅ route approval set`, { type: 'success' }),
      );
  }

  /** Exit node approval (autoApprovers.exitNode) */
  createExitApproval(): void {
    const p = this.ctxFlowPos();
    this.closeCtx();
    this.dialog
      .openDialog({
        title: $localize`:@@app.acl-graph.exit-approval-title:✅ Exit node auto-approval (autoApprovers.exitNode)`,
        value: { approvers: this.policy().autoApprovers?.exitNode ?? [] },
        schema: v.object({ approvers: this.membersField('tagowner') }),
        applyValue: async (val: any) => {
          const cur = structuredClone(this.policy()) as Record<string, any>;
          const aa: Record<string, any> = cur['autoApprovers'] ?? {};
          aa['exitNode'] = val['approvers'] ?? [];
          cur['autoApprovers'] = aa;
          if (p)
            this.onNodesChange([
              { id: 'aa:exitNode', type: 'add', item: { id: 'aa:exitNode', type: 'placeholder', position: p, data: {} } },
            ]);
          this.valueAndTouchedChange(cur);
          return true;
        },
      })
      .closed.subscribe(
        (r) =>
          r &&
          this.toast.add($localize`:@@app.acl-graph.exit-approval-set:✅ exit node approval set`, {
            type: 'success',
          }),
      );
  }

  // ---------------- New group / host / tagOwners ----------------

  private setPolicySection(section: string, key: string, value: unknown): void {
    const cur = structuredClone((this.value$() ?? {}) as GraphPolicy) as Record<string, any>;
    cur[section] = { ...(cur[section] ?? {}), [key]: value };
    this.valueAndTouchedChange(cur);
  }

  /** Group members / tag owners / approvers: the shared picker definition of each position */
  private membersField(ctx: 'group-member' | 'tagowner') {
    return v.pipe(
      v.array(v.pipe(v.string(), setComponent('editable-badge'))),
      setComponent('column-group'),
      actions.inputs.patch({
        addDefine: createSourceListDefine(sourceOptions(ctx, this.pickerSources())),
      }),
      actions.wrappers.set(['label-wrapper']),
      actions.props.patch({ labelPosition: 'left' }),
      v.title($localize`:@@app.validation.members:👥 Members`),
    );
  }

  private nextDefaultName(exists: (name: string) => boolean, prefix: string): string {
    let i = 1;
    while (exists(`${prefix}${i}`)) i++;
    return `${prefix}${i}`;
  }

  /** Graph-only entry: users are tailnet identities (created on the user page), so the graph cannot
   * "create" a user. What the graph does is place the user's card on the canvas; the user drags it
   * onto a rule to build the connection. Placed cards are session-only (a card that never gets
   * connected is dropped on the next load, exactly like the placeholder seeds). */
  createUserRef(): void {
    const p = this.ctxFlowPos();
    this.closeCtx();
    const users = this.pickerSources().users;
    if (!users.length) {
      this.toast.add(
        $localize`:@@app.acl-graph.no-users:No tailnet users available (create them on the user page first)`,
        { type: 'error' },
      );
      return;
    }
    const opts = users.map((u) => `${u}@`);
    this.dialog
      .openDialog({
        title: $localize`:@@app.acl-graph.place-user-title:➕ Place user card (reference a tailnet user)`,
        value: { user: opts[0] },
        schema: v.object({
          // plain picklists need the select component + options input (node.ts pattern), otherwise
          // the dialog renders an empty select ("------")
          user: v.pipe(
            v.picklist(opts),
            setComponent('select'),
            actions.inputs.patch({ options: opts }),
            v.title($localize`:@@app.validation.user:user`),
          ),
        }),
        applyValue: async (val: any) => {
          const alias = val['user'] as string;
          const pos = p ?? { x: 40, y: 20 };
          this.placed.update((s) => ({ ...s, [`al:${alias}`]: pos }));
          return true;
        },
      });
  }

  /** Card right-click: drop the placed card (the user is a tailnet identity; nothing is written back) */
  removePlaced(alias: string): void {
    this.placed.update((s) => {
      const { [`al:${alias}`]: _drop, ...rest } = s;
      return rest;
    });
    this.closeCtx();
  }

  protected readonly isPlaced = (alias: string | undefined): boolean => !!alias && !!this.placed()[`al:${alias}`];

  createGroup(): void {
    const p = this.ctxFlowPos();
    this.closeCtx();
    const groups = this.policy().groups ?? {};
    this.dialog
      .openDialog({
        title: $localize`:@@app.acl-graph.new-group-title:➕ New group`,
        value: { name: this.nextDefaultName((n) => `group:${n}` in groups, 'group-'), members: [] },
        schema: v.object({
          name: v.pipe(
            v.string(),
            v.check(
              (x: string) => /^[\w-]+$/.test(x),
              $localize`:@@app.validation.chars-only:letters/digits/-/_ only`,
            ),
            v.check(
              (x: string) => !(`group:${x}` in groups),
              $localize`:@@app.validation.group-exists:this group already exists`,
            ),
            v.title($localize`:@@app.validation.group-name:name (group:)`),
          ),
          members: this.membersField('group-member'),
        }),
        applyValue: async (val: any) => {
          if (p)
            this.onNodesChange([
              { id: `al:group:${val.name}`, type: 'add', item: { id: `al:group:${val.name}`, type: 'placeholder', position: p, data: {} } },
            ]);
          this.setPolicySection('groups', `group:${val.name}`, val.members ?? []);
          return true;
        },
      })
      .closed.subscribe(
        (r) => r && this.toast.add($localize`:@@app.acl-graph.group-created:✅ group created`, { type: 'success' }),
      );
  }

  createHost(): void {
    const p = this.ctxFlowPos();
    this.closeCtx();
    const hosts = this.policy().hosts ?? {};
    this.dialog
      .openDialog({
        title: $localize`:@@app.acl-graph.new-host-title:➕ New host`,
        value: { name: this.nextDefaultName((n) => n in hosts, 'host-'), ip: '' },
        schema: v.object({
          name: v.pipe(
            v.string(),
            v.check(
              (x: string) => /^[\w-]+$/.test(x),
              $localize`:@@app.validation.chars-only:letters/digits/-/_ only`,
            ),
            v.check(
              (x: string) => !(x in hosts),
              $localize`:@@app.validation.host-exists:this host already exists`,
            ),
            v.title($localize`:@@app.validation.name:name`),
          ),
          ip: v.pipe(ipCidrField(), v.title($localize`:@@app.validation.ip-cidr:ip/CIDR (v4/v6)`)),
        }),
        applyValue: async (val: any) => {
          if (p)
            this.onNodesChange([
              { id: `al:${val.name}`, type: 'add', item: { id: `al:${val.name}`, type: 'placeholder', position: p, data: {} } },
            ]);
          this.setPolicySection('hosts', val.name, val.ip);
          return true;
        },
      })
      .closed.subscribe(
        (r) => r && this.toast.add($localize`:@@app.acl-graph.host-created:✅ host created`, { type: 'success' }),
      );
  }

  createTagOwner(): void {
    const p = this.ctxFlowPos();
    this.closeCtx();
    const tagOwners = this.policy().tagOwners ?? {};
    this.dialog
      .openDialog({
        title: $localize`:@@app.acl-graph.tag-owners-title:⚙️ Set tag owners (tagOwners)`,
        value: {
          tag: this.nextDefaultName((n) => n in tagOwners, 'tag:tag-'),
          owners: [],
        },
        schema: v.object({
          tag: v.pipe(
            v.string(),
            v.check(
              (x: string) => /^tag:[\w-]+$/.test(x),
              $localize`:@@app.validation.tag-format:format: tag:xxx`,
            ),
            v.title($localize`:@@app.validation.tag:tag`),
          ),
          owners: this.membersField('tagowner'),
        }),
        applyValue: async (val: any) => {
          // tag 别名未引用时不渲染；占位种子在下次重建被丢弃（官方语义：节点不存在则位置不存在）
          if (p)
            this.onNodesChange([
              { id: `al:${val.tag}`, type: 'add', item: { id: `al:${val.tag}`, type: 'placeholder', position: p, data: {} } },
            ]);
          this.setPolicySection('tagOwners', val.tag, val.owners ?? []);
          return true;
        },
      })
      .closed.subscribe(
        (r) =>
          r && this.toast.add($localize`:@@app.acl-graph.tagowners-updated:✅ tagOwners updated`, {
            type: 'success',
          }),
      );
  }
}
