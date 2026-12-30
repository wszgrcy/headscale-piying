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
  AclRule,
  createSourceListDefine,
  ensureDstPort,
  GraphDevice,
  GraphPolicy,
  classifyAlias,
  ipCidrField,
  isValidPortList,
  resolveAlias,
  isPortCapableProto,
  splitDst,
} from './alias';
import {
  AliasData,
  CtxMenu,
  GraphMode,
  buildConfigGraph,
  buildDeviceGraph,
  groupAt,
  groupRules,
} from './graph';
import type { SourceOption } from '../source-picker/type';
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
  // Same height as the Editor tab (25rem); does not rely on when the union's h-100 utility class takes effect
  styles: [
    `
      :host {
        display: block;
        height: 25rem;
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
  /** Context menu is mounted via CDK overlay on a virtual origin at the viewport origin, placed at the click point with offsetX/Y; push keeps it inside the viewport near edges */
  readonly ctxPositions: ConnectedPosition[] = [
    { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'top' },
  ];
  /** Alias node ids whose device list is expanded */
  readonly expanded = signal<Record<string, boolean>>({});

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
        : buildConfigGraph(this.policy(), this.devices(), knownPos);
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

  /** Edge remove changes carry the ACL semantics; everything else (select etc) just updates the view */
  onEdgesChange(changes: XYEdgeChange[]): void {
    const mode = this.mode();
    const removedIds = new Set(changes.flatMap((c) => (c.type === 'remove' ? [c.id] : [])));
    if (removedIds.size) this.removeEdges(this.edges().filter((e) => removedIds.has(e.id)));
    this.views.update((s) => ({
      ...s,
      [mode]: { ...s[mode], edges: new EdgeChangeset<XYEdge>(changes).applyTo(s[mode].edges) },
    }));
  }

  readonly isValidConnection = (c: XYConnection): boolean => {
    if (this.mode() === 'device') return false;
    if (!c.target) return false;
    const fromRule = c.source.startsWith('rule:');
    const toRule = c.target.startsWith('rule:');
    if (fromRule && toRule) return false;
    if (!fromRule && !toRule) return c.source !== c.target;
    return true;
  };

  onConnect(c: XYConnection): void {
    const acls = structuredClone(this.rules());
    const srcIsRule = c.source.startsWith('rule:');
    if (srcIsRule && c.target.startsWith('al:')) {
      const alias = c.target.slice(3);
      // Members share src/dst; edge add/remove must apply to every member of the group, otherwise the group splits apart
      for (const i of groupAt(acls, Number(c.source.slice(5)))) {
        const rule = acls[i]!;
        // Do not re-add an existing entry for the same alias (may carry ports); new entries auto-get default port * (editable afterwards)
        if (!rule.dst.some((d) => splitDst(d).alias === alias)) rule.dst.push(ensureDstPort(alias));
      }
    } else if (!srcIsRule && c.target.startsWith('rule:')) {
      const alias = c.source.slice(3);
      for (const i of groupAt(acls, Number(c.target.slice(5)))) {
        const rule = acls[i]!;
        if (!rule.src.includes(alias)) rule.src.push(alias);
      }
    } else if (!srcIsRule && c.target.startsWith('al:')) {
      acls.push({
        action: 'accept',
        src: [c.source.slice(3)],
        dst: [ensureDstPort(c.target.slice(3))],
      });
    }
    this.setAcls(acls);
  }

  removeEdges(deleted: XYEdge[]): void {
    const acls = structuredClone(this.rules());
    for (const e of deleted) {
      const dir = e.data['dir'] as string;
      const alias = e.data['alias'] as string;
      // Grab all group members before deleting, so the merge key changing mid-deletion cannot cause missed deletes
      for (const i of groupAt(acls, e.data['rule'] as number)) {
        const rule = acls[i]!;
        const list = dir === 'src' ? rule.src : rule.dst;
        const idx = list.indexOf(alias);
        if (idx >= 0) list.splice(idx, 1);
      }
    }
    this.setAcls(acls.filter((r) => r.src.length || r.dst.length));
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
    this.ctx.set({ x: ev.x, y: ev.y, kind: 'edge', edge: ev.edge });
  }

  openPaneCtx(ev: XYContextEvent): void {
    this.ctx.set({ x: ev.x, y: ev.y, kind: 'pane' });
  }

  closeCtx(): void {
    this.ctx.set(null);
  }

  // ---------------- Rule editing ----------------

  private pickerSources() {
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
          this.devices()
            .map((d) => d.ips[0])
            .filter((x): x is string => !!x),
        ),
      ],
    };
  }

  /** Selectable protocol names when no protocol is configured (custom protocol numbers go through freeText input) */
  protected readonly edgeRuleIndex = (e?: XYEdge | null): number | null => {
    const i = e?.data?.['rule'];
    return typeof i === 'number' ? i : null;
  };

  protected readonly edgeSide = (e?: XYEdge | null): string | null => {
    const d = e?.data?.['dir'];
    return typeof d === 'string' ? d : null;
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
        for (const m of members)
          acls[m]!.dst = acls[m]!.dst.map((d) => {
            const { alias } = splitDst(d);
            // Backend hard rule: dst '*' and colon-carrying aliases (tag:/group:/autogroup:) must carry an explicit port
            return alias === '*' || /^(tag:|group:|autogroup:)/.test(alias) ? `${alias}:*` : alias;
          });
        this.toast.add(`⚠️ protocol ${p} doesn't support ports, rule ports normalized to *`);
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
    this.toast.add('📋 rule copied, edges kept; just edit proto/ports');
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
      `📋 copied ${list.length} devices expanded from ${alias}`,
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

  toggleExpand(id: string): void {
    this.expanded.update((m) => ({ ...m, [id]: !m[id] }));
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
      this.toast.add('ℹ️ this alias has no standalone definition to delete', { type: 'info' });
      return;
    }
    delete cur[key][alias];
    this.valueAndTouchedChange(cur);
    this.toast.add(`🗑 deleted definition ${alias}`, { type: 'success' });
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
        title: `🔌 Set ports ${alias}`,
        value: { port: cur },
        schema: v.object({
          port: v.optional(
            v.pipe(
              v.string(),
              v.check(
                isValidPortList,
                'e.g. 80,443 / 8000-8099 (1-65535, ranges ascending); empty = * all ports',
              ),
            ),
          ),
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
      .closed.subscribe((r) => r && this.toast.add('🔌 ports updated', { type: 'success' }));
  }

  // ---------------- New group / host / tagOwners ----------------

  private setPolicySection(section: string, key: string, value: unknown): void {
    const cur = structuredClone((this.value$() ?? {}) as GraphPolicy) as Record<string, any>;
    cur[section] = { ...(cur[section] ?? {}), [key]: value };
    this.valueAndTouchedChange(cur);
  }

  /** Selectable categories for membersPicker: group members allow only user@; tagOwners owners allow user@/group:/tag: */
  private membersPicker(opts: { group?: boolean; tag?: boolean } = {}): SourceOption[] {
    const src = this.pickerSources();
    const out: SourceOption[] = [
      {
        label: 'User',
        children: src.users.map((u) => ({ label: `${u}@`, value: `${u}@` })),
      },
    ];
    if (opts.group) {
      out.push({
        label: 'Group',
        children: src.groups.map((g) => ({ label: g, value: g })),
      });
    }
    if (opts.tag) {
      out.push({
        label: 'Tag',
        children: src.tags.map((t) => ({ label: t, value: t })),
      });
    }
    return out;
  }

  private membersField(opts: { group?: boolean; tag?: boolean } = {}) {
    return v.pipe(
      v.array(v.pipe(v.string(), setComponent('editable-badge'))),
      setComponent('column-group'),
      actions.inputs.patch({ addDefine: createSourceListDefine(this.membersPicker(opts)) }),
      actions.wrappers.set(['label-wrapper']),
      actions.props.patch({ labelPosition: 'left' }),
      v.title('👥 Members'),
    );
  }

  private nextDefaultName(exists: (name: string) => boolean, prefix: string): string {
    let i = 1;
    while (exists(`${prefix}${i}`)) i++;
    return `${prefix}${i}`;
  }

  createGroup(): void {
    const p = this.ctxFlowPos();
    this.closeCtx();
    const groups = this.policy().groups ?? {};
    this.dialog
      .openDialog({
        title: '➕ New group',
        value: { name: this.nextDefaultName((n) => `group:${n}` in groups, 'group-'), members: [] },
        schema: v.object({
          name: v.pipe(
            v.string(),
            v.check((x: string) => /^[\w-]+$/.test(x), 'letters/digits/-/_ only'),
            v.check((x: string) => !(`group:${x}` in groups), 'this group already exists'),
            v.title('name (group:)'),
          ),
          members: this.membersField(),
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
      .closed.subscribe((r) => r && this.toast.add('✅ group created', { type: 'success' }));
  }

  createHost(): void {
    const p = this.ctxFlowPos();
    this.closeCtx();
    const hosts = this.policy().hosts ?? {};
    this.dialog
      .openDialog({
        title: '➕ New host',
        value: { name: this.nextDefaultName((n) => n in hosts, 'host-'), ip: '' },
        schema: v.object({
          name: v.pipe(
            v.string(),
            v.check((x: string) => /^[\w-]+$/.test(x), 'letters/digits/-/_ only'),
            v.check((x: string) => !(x in hosts), 'this host already exists'),
            v.title('name'),
          ),
          ip: v.pipe(ipCidrField(), v.title('ip / CIDR (v4/v6 both ok)')),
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
      .closed.subscribe((r) => r && this.toast.add('✅ host created', { type: 'success' }));
  }

  createTagOwner(): void {
    const p = this.ctxFlowPos();
    this.closeCtx();
    const tagOwners = this.policy().tagOwners ?? {};
    this.dialog
      .openDialog({
        title: '⚙️ Set tag owners (tagOwners)',
        value: {
          tag: this.nextDefaultName((n) => n in tagOwners, 'tag:tag-'),
          owners: [],
        },
        schema: v.object({
          tag: v.pipe(
            v.string(),
            v.check((x: string) => /^tag:[\w-]+$/.test(x), 'format: tag:xxx'),
            v.title('tag'),
          ),
          owners: this.membersField({ group: true, tag: true }),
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
      .closed.subscribe((r) => r && this.toast.add('✅ tagOwners updated', { type: 'success' }));
  }
}
