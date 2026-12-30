import * as v from 'valibot';
import { HttpErrorResponse } from '@angular/common/http';
import {
  _PiResolvedCommonViewFieldConfig,
  FieldLogicGroup,
  NFCSchema,
  setAlias,
  setComponent,
} from '@piying/view-angular-core';
import { actions } from '@piying/view-angular';
import { firstValueFrom } from 'rxjs';
import { ApiService } from '../../service/api.service';
import { ACLSchema } from '../../define/acl';
import { AclRule, ensureDstPort } from '../../component/acl-graph/alias';
import { ToastService } from '../../service/toast.service';
function getErrorMessage(e: unknown): string {
  if (e instanceof HttpErrorResponse) {
    const err = e.error as { message?: string } | null;
    return err?.message || `${e.status} ${e.statusText}`;
  }
  return e instanceof Error ? e.message : String(e);
}

/** legacy top-level keys from the v1 policy engine; the v2 engine in v0.29 rejects them outright, so warn with a readable hint up front */
const LEGACY_POLICY_KEYS = [
  'routes',
  'exitNode',
  'src_ports',
  'derpMap',
  'derp',
  'dns',
  'paths',
  'roles',
  'oidcIssuers',
];

function getPolicyString(field: _PiResolvedCommonViewFieldConfig): string {
  const editorField = field.get(['@aclContent'])!;
  const content = editorField.form.control!.value;
  return JSON.stringify(normalizeForBackend(content));
}

/**
 * final transform before submit/check:
 * - dst defaults to ":*" (backend hard rule: every dst must carry a port);
 * -  half-finished rules with empty src or dst (orphan nodes on the graph) would be rejected / are meaningless, silently skipped on submit.
 */
function normalizeForBackend(policy: Record<string, unknown>): Record<string, unknown> {
  const out = structuredClone(policy ?? {});
  if (Array.isArray(out['acls'])) {
    out['acls'] = (out['acls'] as AclRule[])
      .filter((r) => (r.src?.length ?? 0) > 0 && (r.dst?.length ?? 0) > 0)
      .map((r) => ({ ...r, dst: r.dst.map(ensureDstPort) }));
  }
  return out;
}

function findLegacyKeys(policy: string): string[] {
  try {
    const obj = JSON.parse(policy) as Record<string, unknown>;
    return LEGACY_POLICY_KEYS.filter((key) => key in obj);
  } catch {
    return [];
  }
}

async function requestACL(field: _PiResolvedCommonViewFieldConfig) {
  const api = field.context['api'] as ApiService;

  const value = await firstValueFrom(api.GetPolicy());

  const editorField = field.get(['@aclContent'])!;
  editorField.form.control!.updateValue(JSON.parse(value.policy ?? '{}'));
}
export const ACLPageDefine = v.pipe(
  v.object({
    acl: v.pipe(
      v.union([
        v.pipe(
          v.any(),
          setComponent('acl-graph'),
          setAlias('graph'),
          actions.class.component('h-100'),
          v.title('Graph'),
        ),
        v.pipe(
          ACLSchema,
          v.title('View'),
          actions.wrappers.patchAsync('div', [actions.class.component('*:w-full')]),
        ),
        v.pipe(
          v.any(),
          setComponent('acl-text-editor'),
          setAlias('editor'),
          actions.class.component('h-100'),
          actions.hooks.merge({
            allFieldsResolved: async (field) => {
              // fetch from backend only on first load (nothing local yet); avoids switching to Editor overwriting unsaved Graph/View edits
              const c = field.get(['@aclContent'])!;
              const cur = c.form.control!.value;
              if (cur && Object.keys(cur).length) return;
              requestACL(field);
            },
          }),
          v.title('Editor'),
        ),
      ]),
      actions.inputs.patchAsync({
        beforeChange: (field) => {
          return (index: number) => {
            const control = (field.form.control as unknown as FieldLogicGroup).fixedControls$()[
              index
            ];
            control.updateValue(field.form.control!.value$$());
          };
        },
      }),
      setAlias('aclContent'),
      setComponent('tabs'),
    ),

    bottom: v.pipe(
      v.object({
        reset: v.pipe(
          NFCSchema,
          setComponent('input-button'),
          actions.inputs.patch({ type: 'reset', color: 'error' }),
          actions.inputs.patchAsync({
            clicked: (field) => {
              return () => {
                return requestACL(field);
              };
            },
          }),
        ),
        check: v.pipe(
          NFCSchema,
          setComponent('button'),
          actions.inputs.patch({ content: 'check', color: 'accent' }),
          actions.inputs.patchAsync({
            clicked: (field) => {
              return async () => {
                const api = field.context['api'] as ApiService;
                const toast = field.context['toast'] as ToastService;
                const policy = getPolicyString(field);

                const legacy = findLegacyKeys(policy);
                if (legacy.length) {
                  toast.add(
                    `Policy check failed: legacy key(s) ${legacy.join(', ')} are not supported by headscale v0.29 policy v2`,
                    { type: 'error' },
                  );
                  return;
                }

                try {
                  await firstValueFrom(api.CheckPolicy({ policy }));
                } catch (e) {
                  toast.add(`Policy check failed: ${getErrorMessage(e)}`, { type: 'error' });
                  return;
                }
                toast.add('Policy check passed', { type: 'success' });
              };
            },
          }),
        ),
        submit: v.pipe(
          NFCSchema,
          setComponent('input-button'),
          actions.inputs.patch({ type: 'submit', color: 'primary' }),
          actions.inputs.patchAsync({
            clicked: (field) => {
              return async () => {
                const api = field.context['api'] as ApiService;
                const toast = field.context['toast'] as ToastService;
                const policy = getPolicyString(field);

                const legacy = findLegacyKeys(policy);
                if (legacy.length) {
                  toast.add(
                    `Policy rejected: legacy key(s) ${legacy.join(', ')} are not supported by headscale v0.29 policy v2`,
                    { type: 'error' },
                  );
                  return;
                }

                try {
                  await firstValueFrom(api.CheckPolicy({ policy }));
                } catch (e) {
                  toast.add(`Policy check failed: ${getErrorMessage(e)}`, { type: 'error' });
                  return;
                }

                await firstValueFrom(api.SetPolicy({ policy }));
                toast.add('update ACL success', { type: 'success' });
              };
            },
          }),
        ),
      }),
      actions.wrappers.set(['div']),
      actions.class.top('flex flex-wrap gap-2 justify-end'),
    ),
  }),
  actions.wrappers.set(['div']),
  actions.class.top('p-2 sm:p-4'),
);
