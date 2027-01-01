import * as v from 'valibot';
import { computed } from '@angular/core';
import { actions, asControl, renderConfig, setAlias, setComponent } from '@piying/view-angular-core';
import { AclService } from '../component/wrapper/acl-service/service';
import {
  GRANT_IP_SUGGESTIONS,
  PROTO_OPTIONS,
  SSH_ACTIONS,
  checkPeriodField,
  grantIpField,
  isHostName,
  isTagName,
  ipCidrField,
} from '../acl';

/**
 * The View form schema. Every definition of the policy language (types, IP/CIDR rules, ports,
 * protocols, autogroups, capability names, picker positions) comes from src/app/acl — the graph and
 * the Monaco editor use the same module, so the three tabs can never drift apart.
 */

/** editable-select of the aliases defined so far, suggestions from the shared picker sources */
const ipCidrSelect = () =>
  v.pipe(
    v.string(),
    ipCidrField(),
    asControl(),
    setComponent('editable-select'),
    actions.inputs.patchAsync({
      options: (field) => {
        const sources = field.injector.get(AclService).sources$$;
        return computed(() => sources().cidrs);
      },
    }),
    actions.inputs.patch({
      emptyContent: $localize`:@@app.acl.empty-ip-cidr:[ip/cidr]`,
      inputEnable: true,
    }),
    actions.wrappers.patch(['label-wrapper']),
    actions.props.patch({ labelPosition: 'left' }),
    v.title($localize`:@@app.acl.field-ip-cidr:ip/cidr`),
  );

/** badge list whose "add" goes through the shared picker of one position */
const aliasBadges = (title: string, ctx: Parameters<AclService['addDefine']>[0], usePort?: boolean) =>
  v.pipe(
    v.array(v.pipe(v.string(), setComponent('editable-badge'))),
    setComponent('column-group'),
    actions.inputs.patchAsync({
      addDefine: (field) => field.injector.get(AclService).addDefine(ctx, usePort),
    }),
    actions.wrappers.set(['label-wrapper']),
    actions.props.patch({ labelPosition: 'left' }),
    v.title(title),
  );

export const ACLSchema = v.pipe(
  v.looseObject({
    hosts: v.pipe(
      v.optional(
        v.pipe(
          v.record(
            v.pipe(
              v.string(),
              v.minLength(1),
              v.check(
                isHostName,
                $localize`:@@app.validation.hostname-no-at:the hostname cannot include @ or : (IPv6 hosts are not allowed)`,
              ),
              actions.attributes.patch({ placeholder: $localize`:@@app.acl.field-host:host` }),
              v.title($localize`:@@app.acl.field-host:host`),
              actions.props.patch({ floating: true, labelInline: true }),
            ),
            ipCidrSelect(),
          ),
          setComponent('edit-group'),
        ),
      ),
      v.title($localize`:@@app.acl.field-hosts:hosts`),
      actions.wrappers.patch(['fieldset']),
      actions.class.top('bg-base-200 border-base-300 rounded-box w-xs border p-4'),
    ),
    groups: v.pipe(
      v.optional(
        v.pipe(
          v.record(
            v.pipe(
              v.string(),
              v.minLength(1),
              v.transform((input) => `group:${input}`),
              actions.attributes.patch({ placeholder: $localize`:@@app.validation.name:name` }),
              actions.class.top('min-w-20'),
              v.title($localize`:@@app.validation.name:name`),
              actions.props.patch({ floating: true, labelInline: true }),
            ),
            // group members are users; options come from the shared picker definition
            v.pipe(
              v.array(
                v.pipe(
                  v.string(),
                  setComponent('editable-select'),
                  actions.inputs.patch({
                    filterEnable: true,
                    emptyContent: $localize`:@@app.acl.empty-user:[User]`,
                  }),
                  actions.inputs.patchAsync({
                    options: (field) => field.injector.get(AclService).flat['group-member'],
                  }),
                ),
              ),
              setComponent('column-group'),
              v.title($localize`:@@app.acl.field-users:users`),
              actions.wrappers.patch(['label-wrapper']),
              actions.props.patch({ labelPosition: 'left' }),
            ),
          ),
          setComponent('edit-group'),
        ),
      ),
      v.title($localize`:@@app.acl.field-groups:groups`),
      actions.wrappers.patch(['fieldset']),
      actions.class.top('bg-base-200 border-base-300 rounded-box w-xs border p-4'),
    ),
    acls: v.pipe(
      v.optional(
        v.array(
          v.looseObject({
            action: v.pipe(v.literal('accept'), renderConfig({ hidden: true }), setComponent('')),
            src: aliasBadges($localize`:@@app.acl.field-src:src`, 'acl-src'),
            dst: aliasBadges($localize`:@@app.acl.field-dst:dst`, 'acl-dst', true),
            proto: v.pipe(
              v.optional(
                v.union([v.string(), v.picklist([...PROTO_OPTIONS])]),
              ),
              setComponent('editable-select'),
              asControl(),
              actions.class.component('min-w-20'),
              actions.inputs.patch({
                inputEnable: true,
                inputPlaceholder: $localize`:@@app.acl.select-or-input:Select Or Input`,
                options: [...PROTO_OPTIONS],
              }),
              actions.wrappers.set(['label-wrapper']),
              actions.props.patch({ labelPosition: 'left' }),
              v.title($localize`:@@app.acl.field-proto:proto`),
            ),
          }),
        ),
      ),
      actions.inputs.patch({
        defaultValue: () => ({ action: 'accept', src: [], dst: [] }),
      }),
      setComponent('row-group'),
      v.title($localize`:@@app.acl.field-acls:acls`),
      actions.wrappers.patch(['fieldset']),
      actions.class.top('bg-base-200 border-base-300 rounded-box w-xs border p-4'),
    ),
    ssh: v.pipe(
      v.optional(
        v.array(
          v.looseObject({
            action: v.pipe(
              v.picklist([...SSH_ACTIONS]),
              actions.inputs.patchAsync({
                options: (field) => computed(() => field.props()['options']),
              }),
              actions.wrappers.set(['label-wrapper']),
              actions.props.patch({ labelPosition: 'left' }),
              v.title($localize`:@@app.acl.field-action:action`),
            ),
            src: aliasBadges($localize`:@@app.acl.field-src:src`, 'ssh-src'),
            dst: aliasBadges($localize`:@@app.acl.field-dst:dst`, 'ssh-dst'),
            users: v.optional(aliasBadges($localize`:@@app.acl.field-users:users`, 'ssh-users')),
            // v2 parses this as a string: "always" or a Go duration, only legal with action=check, <= 168h
            checkPeriod: v.pipe(
              v.optional(v.pipe(v.string(), checkPeriodField())),
              v.title($localize`:@@app.acl.field-check-period:checkPeriod`),
            ),
          }),
        ),
      ),
      setComponent('row-group'),
      v.title($localize`:@@app.acl.field-ssh:ssh`),
      actions.wrappers.patch(['fieldset']),
      actions.class.top('bg-base-200 border-base-300 rounded-box w-xs border p-4'),
    ),
    tagOwners: v.pipe(
      v.optional(
        v.record(
          v.pipe(
            v.string(),
            // v2 requires the name after `tag:` to start with an ASCII letter (ErrTagNameMustStartWithLetter)
            v.check(
              isTagName,
              $localize`:@@app.validation.tag-name-start-letter:tag name must start with an ASCII letter`,
            ),
            v.transform((input) => `tag:${input}`),
            actions.attributes.patch({ placeholder: $localize`:@@app.validation.tag:tag` }),
            v.title($localize`:@@app.validation.tag:tag`),
            actions.props.patch({ floating: true, labelInline: true }),
            actions.class.top('min-w-20'),
          ),
          aliasBadges($localize`:@@app.acl.field-owners:owners`, 'tagowner'),
        ),
      ),
      setComponent('edit-group'),
      v.title($localize`:@@app.acl.field-tag-owners:tagOwners`),
      actions.wrappers.patch(['fieldset']),
      actions.class.top('bg-base-200 border-base-300 rounded-box w-xs border p-4'),
    ),
    autoApprovers: v.pipe(
      v.optional(
        v.looseObject({
          routes: v.optional(
            v.pipe(
              v.record(
                v.pipe(
                  v.string(),
                  actions.attributes.patch({ placeholder: $localize`:@@app.acl.cidr:cidr` }),
                  v.title($localize`:@@app.acl.cidr:cidr`),
                  actions.props.patch({ floating: true, labelInline: true }),
                  actions.class.top('min-w-20'),
                ),
                aliasBadges($localize`:@@app.acl.field-approvers:approvers`, 'approver'),
              ),
              setComponent('edit-group'),
              v.title($localize`:@@app.acl.field-routes:routes`),
              actions.wrappers.patch(['fieldset']),
              actions.class.top('bg-base-200 border-base-300 rounded-box w-xs border p-4'),
            ),
          ),
          exitNode: v.optional(
            v.pipe(
              aliasBadges($localize`:@@app.acl.field-exit-node:exitNode`, 'approver'),
              actions.props.patch({ labelPosition: 'left' }),
              actions.wrappers.patch(['label-wrapper']),
            ),
          ),
        }),
      ),
      v.title($localize`:@@app.acl.field-auto-approvers:autoApprovers`),
      actions.wrappers.patch(['fieldset']),
      actions.class.top('bg-base-200 border-base-300 rounded-box w-xs border p-4'),
    ),
    // v0.29: top-level switch that tags every node with the randomize-client-port capability
    randomizeClientPort: v.pipe(
      v.optional(v.boolean(), false),
      v.title($localize`:@@app.acl.field-randomize-client-port:randomizeClientPort`),
      actions.wrappers.set(['label-wrapper']),
      actions.props.patch({ labelPosition: 'left' }),
    ),
    // v0.29: per-node tailscale capabilities; ipPool and other niche fields stay in the Editor tab
    nodeAttrs: v.pipe(
      v.optional(
        v.array(
          v.looseObject({
            target: aliasBadges($localize`:@@app.acl.field-target:target`, 'nodeattr-target'),
            attr: aliasBadges($localize`:@@app.acl.field-attr:attr`, 'grant-app'),
          }),
        ),
      ),
      actions.inputs.patch({
        defaultValue: () => ({ target: [], attr: [] }),
      }),
      setComponent('row-group'),
      v.title($localize`:@@app.acl.field-node-attrs:nodeAttrs`),
      actions.wrappers.patch(['fieldset']),
      actions.class.top('bg-base-200 border-base-300 rounded-box w-xs border p-4'),
    ),
    // v0.29 grants (ip / app capability grants); the graph tab renders them as rule cards too
    grants: v.pipe(
      v.optional(
        v.array(
          // row-level constraints (ip/app not both empty, app + autogroup:internet, default-route cidr,
          // via tags only) are reported by the backend check; a row-level v.check breaks row-group writes
          v.looseObject({
            // hidden literal: the same 4-field layout as an acls row (hidden + 2 column-group + 1 editable-select);
            // row-group writes fail past 3 array fields, and this action is dropped by normalizeForBackend
            action: v.pipe(v.literal('accept'), renderConfig({ hidden: true }), setComponent('')),
            src: aliasBadges($localize`:@@app.acl.field-src:src`, 'grant-src'),
            dst: aliasBadges($localize`:@@app.acl.field-dst:dst`, 'grant-dst'),
            ip: v.pipe(
              // single-value editable-select (proto isomorphic); the backend array is joined on load, split on submit
              v.optional(
                v.pipe(
                  v.any(),
                  v.transform((input) => (Array.isArray(input) ? input.join(',') : String(input ?? ''))),
                  grantIpField(),
                ),
              ),
              setComponent('editable-select'),
              asControl(),
              actions.class.component('min-w-20'),
              actions.inputs.patch({
                inputEnable: true,
                inputPlaceholder: $localize`:@@app.acl.field-protocol-port:protocol:port`,
                options: [...GRANT_IP_SUGGESTIONS],
              }),
              actions.wrappers.set(['label-wrapper']),
              actions.props.patch({ labelPosition: 'left' }),
              v.title($localize`:@@app.acl.field-ip:ip`),
            ),
            // app / via grants stay in the Editor tab; the graph edits them on the card
            app: v.optional(v.pipe(v.record(v.string(), v.array(v.any())), renderConfig({ hidden: true }))),
            via: v.optional(v.pipe(v.array(v.string()), renderConfig({ hidden: true }))),
          }),
        ),
      ),
      actions.inputs.patch({
        defaultValue: () => ({ action: 'accept', src: [], dst: [], ip: '' }),
      }),
      setComponent('row-group'),
      v.title($localize`:@@app.acl.field-grants:grants`),
      actions.wrappers.patch(['fieldset']),
      actions.class.top('bg-base-200 border-base-300 rounded-box w-xs border p-4'),
    ),
  }),
  setAlias('aclView'),
  actions.providers.patch([AclService]),
);
