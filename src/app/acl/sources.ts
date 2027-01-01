import type { Signal } from '@angular/core';
import * as v from 'valibot';
import { _PiResolvedCommonViewFieldConfig, actions, NFCSchema, setComponent } from '@piying/view-angular-core';
import type { SourceOption } from '../component/source-picker/type';
import { ipCidrField } from './net';
import { AUTOGROUPS, CAP_OPTIONS, GRANT_IP_SUGGESTIONS, isCapName, isHostName, isTagName, SSH_ACTIONS } from './rules';

/**
 * One definition of "what can be picked in each position of the policy language".
 * Both the View form (dynamic signals from the form + the node list) and the Graph dialogs
 * (snapshot of the same data) build their pickers from these lists, so the allowed
 * categories per section live in exactly one place.
 */

/** Everything a picker needs, in one shape (the form and the graph each compute it once) */
export interface PickerSources {
  /** usernames, without '@' */
  users: string[];
  /** `group:x` keys defined in the policy */
  groups: string[];
  /** `tag:x` keys present on devices */
  tags: string[];
  /** host alias -> ip */
  hosts: [string, string][];
  /** device tps + advertised/approved routes */
  cidrs: string[];
}

/** Positions of the policy language that offer an alias picker */
export type PickCtx =
  | 'acl-src'
  | 'acl-dst'
  | 'ssh-src'
  | 'ssh-dst'
  | 'ssh-users'
  | 'nodeattr-target'
  | 'grant-src'
  | 'grant-dst'
  | 'grant-via'
  | 'grant-ip'
  | 'grant-app'
  | 'group-member'
  | 'tagowner'
  | 'approver';

/** Categories each position accepts (mirrors the headscale v2 unmarshal/validate rules) */
const CTX_KINDS: Record<PickCtx, Array<'any' | 'user' | 'group' | 'tag' | 'host' | 'ip'>> = {
  'acl-src': ['any', 'user', 'group', 'ip', 'host', 'tag'],
  'acl-dst': ['any', 'user', 'group', 'ip', 'host', 'tag'],
  'ssh-src': ['user', 'group', 'tag'],
  'ssh-dst': ['user', 'tag'],
  'ssh-users': ['user', 'group', 'tag'],
  'nodeattr-target': ['any', 'user', 'group', 'ip', 'host', 'tag'],
  'grant-src': ['any', 'user', 'group', 'ip', 'host', 'tag'],
  'grant-dst': ['any', 'user', 'group', 'ip', 'host', 'tag'],
  'grant-via': ['tag'],
  'grant-ip': [],
  'grant-app': [],
  'group-member': ['user'],
  'tagowner': ['user', 'group', 'tag'],
  approver: ['user', 'group', 'tag'],
};

/** Autogroup entries each position accepts; empty = no autogroup section */
const CTX_AUTOGROUPS: Record<PickCtx, readonly string[]> = {
  'acl-src': AUTOGROUPS.src,
  'acl-dst': AUTOGROUPS.dst,
  'ssh-src': AUTOGROUPS.sshSrc,
  'ssh-dst': AUTOGROUPS.sshDst,
  'ssh-users': AUTOGROUPS.sshUsers,
  'nodeattr-target': AUTOGROUPS.nodeAttrs,
  'grant-src': AUTOGROUPS.src,
  'grant-dst': AUTOGROUPS.dst,
  'grant-via': [],
  'grant-ip': [],
  'grant-app': [],
  'group-member': [],
  tagowner: [],
  approver: [],
};

/** ssh users list usernames without '@'; every other user position uses `user@` */
const USER_WITHOUT_AT = new Set<PickCtx>(['ssh-users']);

/** The picker options for one position, from one snapshot of the sources */
export function sourceOptions(ctx: PickCtx, s: PickerSources): SourceOption[] {
  const kinds = CTX_KINDS[ctx];
  const out: SourceOption[] = [];
  if (kinds.includes('any')) out.push({ label: $localize`:@@app.acl.any:Any`, value: '*' });
  if (kinds.includes('user')) {
    const at = USER_WITHOUT_AT.has(ctx) ? '' : '@';
    out.push({
      label: $localize`:@@app.acl.user:User`,
      children: s.users.map((u) => ({ label: u, value: `${u}${at}` })),
    });
  }
  if (kinds.includes('group')) {
    out.push({
      label: $localize`:@@app.acl.group:Group`,
      children: s.groups.map((g) => ({ label: g.slice('group:'.length), value: g })),
    });
  }
  if (kinds.includes('tag')) {
    // Custom input creates `tag:<name>`; tagOwners must define it before check passes, which is the
    // intended workflow (backend reports "tag not found" until owners are set).
    out.push({
      label: $localize`:@@app.acl.tag:Tag`,
      prefix: 'tag:',
      children: s.tags.map((t) => ({ label: t.slice('tag:'.length), value: t })),
      define: v.pipe(v.string(), v.check(isTagName, $localize`:@@app.validation.tag-name-start-letter:tag name must start with an ASCII letter`)),
    });
  }
  if (kinds.includes('host')) {
    // Custom host name; the ip is defined on the hosts fieldset / host card afterwards.
    out.push({
      label: $localize`:@@app.acl.host:Host`,
      children: s.hosts.map(([h, ip]) => ({ label: `${h} (${ip})`, value: h })),
      define: v.pipe(v.string(), v.check(isHostName, $localize`:@@app.validation.host-name-no-at:host name cannot include @ or :`)),
    });
  }
  if (kinds.includes('ip')) {
    out.push({
      label: $localize`:@@app.acl.ip-cidr:Ip/Cidr`,
      children: s.cidrs.map((c) => ({ label: c, value: c })),
      define: ipCidrField(),
    });
  }
  if (ctx === 'grant-app') {
    out.push({
      label: $localize`:@@app.acl.cap:Cap`,
      children: CAP_OPTIONS.map((c) => ({ label: c, value: c })),
      define: v.pipe(
        v.string(),
        v.check(isCapName, $localize`:@@app.validation.cap-name:capability name: name / domain/path, not a URL`),
      ),
    });
  }
  if (ctx === 'grant-ip') {
    out.push({
      label: $localize`:@@app.acl.protocol-port:Protocol:port`,
      children: GRANT_IP_SUGGESTIONS.map((i) => ({ label: i, value: i })),
    });
  }
  const ag = CTX_AUTOGROUPS[ctx];
  if (ag.length) {
    out.push({
      label: $localize`:@@app.acl.autogroup:Autogroup`,
      children: ag.map((a) => ({ label: a.slice('autogroup:'.length), value: a })),
    });
  }
  return out;
}

/** Flat value list a chip picker offers for one position (graph rule cards) */
export function chipValues(ctx: PickCtx, s: PickerSources): string[] {
  return sourceOptions(ctx, s).flatMap((o) =>
    o.value ? [o.value] : (o.children ?? []).map((c) => c.value!),
  );
}

/** Options resolved from the form's own AclService (dynamic: follows form edits + the node list) */
type OptionsOf = SourceOption[] | Signal<SourceOption[]>;

/** "add" trigger (button + picker-ref) around a source-picker; options can be static, a signal, or read from the field */
export function createSourceListDefine(
  options: OptionsOf | ((field: _PiResolvedCommonViewFieldConfig) => OptionsOf),
  usePort?: boolean,
) {
  const optionsInput =
    typeof options === 'function'
      ? actions.inputs.patchAsync({ options: (field) => options(field) })
      : actions.inputs.patchAsync({ options: () => options });
  return v.pipe(
    v.string(),
    setComponent('picker-ref'),
    actions.inputs.patch({ changeClose: true }),
    actions.inputs.patch({
      trigger: v.pipe(
        NFCSchema,
        setComponent('button'),
        actions.inputs.patch({
          color: 'primary',
          shape: 'circle',
          size: 'xs',
        }),
        actions.inputs.patchAsync({
          content: () => ({ icon: { fontIcon: 'add' } }),
        }),
        // The button's transform offset causes a scrollbar
        actions.wrappers.patch([{ type: 'div', attributes: { class: 'overflow-hidden' } }]),
      ),
      content: v.pipe(
        v.any(),
        setComponent('source-picker'),
        actions.inputs.patch({ usePort }),
        optionsInput,
      ),
    }),
  );
}

/** Field schema for a badge list that adds entries through the picker of one position */
export function aliasListField(title: string, ctx: PickCtx, sources: () => PickerSources) {
  return v.pipe(
    v.array(v.pipe(v.string(), setComponent('editable-badge'))),
    setComponent('column-group'),
    actions.inputs.patch({
      addDefine: createSourceListDefine(() => sourceOptions(ctx, sources())),
    }),
    actions.wrappers.set(['label-wrapper']),
    actions.props.patch({ labelPosition: 'left' }),
    v.title(title),
  );
}

export { SSH_ACTIONS };
