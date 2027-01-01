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
import { findLegacyKeys, normalizeForBackend, transformFromBackend } from '../../acl';
import { ToastService } from '../../service/toast.service';
function getErrorMessage(e: unknown): string {
  if (e instanceof HttpErrorResponse) {
    const err = e.error as { message?: string } | null;
    return err?.message || `${e.status} ${e.statusText}`;
  }
  return e instanceof Error ? e.message : String(e);
}

function getPolicyString(field: _PiResolvedCommonViewFieldConfig): string {
  const editorField = field.get(['@aclContent'])!;
  const content = editorField.form.control!.value;
  return JSON.stringify(normalizeForBackend(content));
}

async function requestACL(field: _PiResolvedCommonViewFieldConfig) {
  const api = field.context['api'] as ApiService;

  const value = await firstValueFrom(api.GetPolicy());

  const obj = transformFromBackend(JSON.parse(value.policy ?? '{}') as Record<string, unknown>);

  const editorField = field.get(['@aclContent'])!;
  editorField.form.control!.updateValue(obj);
}
export const ACLPageDefine = v.pipe(
  v.object({
    acl: v.pipe(
      v.union([
        v.pipe(
          v.any(),
          setComponent('acl-graph'),
          setAlias('graph'),
          actions.class.component('h-full min-h-0'),
          v.title($localize`:@@app.acl.tab-graph:Graph`),
        ),
        v.pipe(
          ACLSchema,
          v.title($localize`:@@app.acl.tab-view:View`),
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
          v.title($localize`:@@app.acl.tab-editor:Editor`),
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
      // fill the page column height; daisyUI tabs row stays at top, tab-content stretches below at full width
      actions.class.component('flex-1 min-h-0'),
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
          actions.inputs.patch({ content: $localize`:@@app.acl.check:check`, color: 'accent' }),
          actions.inputs.patchAsync({
            clicked: (field) => {
              return async () => {
                const api = field.context['api'] as ApiService;
                const toast = field.context['toast'] as ToastService;
                const policy = getPolicyString(field);

                const legacy = findLegacyKeys(policy);
                if (legacy.length) {
                  toast.add(
                    $localize`:@@app.acl.check-legacy:Policy check failed: legacy key(s) ${legacy.join(', ')}:legacy: are not supported by headscale v0.29 policy v2`,
                    { type: 'error' },
                  );
                  return;
                }

                try {
                  await firstValueFrom(api.CheckPolicy({ policy }));
                } catch (e) {
                  toast.add(
                    $localize`:@@app.acl.check-failed:Policy check failed: ${getErrorMessage(e)}:error:`,
                    { type: 'error' },
                  );
                  return;
                }
                toast.add($localize`:@@app.acl.check-passed:Policy check passed`, { type: 'success' });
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
                    $localize`:@@app.acl.reject-legacy:Policy rejected: legacy key(s) ${legacy.join(', ')}:legacy: are not supported by headscale v0.29 policy v2`,
                    { type: 'error' },
                  );
                  return;
                }

                try {
                  await firstValueFrom(api.CheckPolicy({ policy }));
                } catch (e) {
                  toast.add(
                    $localize`:@@app.acl.check-failed:Policy check failed: ${getErrorMessage(e)}:error:`,
                    { type: 'error' },
                  );
                  return;
                }

                await firstValueFrom(api.SetPolicy({ policy }));
                toast.add($localize`:@@app.acl.update-success:update ACL success`, { type: 'success' });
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
  actions.class.top('p-2 sm:p-4 flex flex-col min-h-0 h-full'),
);
