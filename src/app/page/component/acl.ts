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
import { ToastService } from '../../service/toast.service';
function getErrorMessage(e: unknown): string {
  if (e instanceof HttpErrorResponse) {
    const err = e.error as { message?: string } | null;
    return err?.message || `${e.status} ${e.statusText}`;
  }
  return e instanceof Error ? e.message : String(e);
}

async function requestACL(field: _PiResolvedCommonViewFieldConfig) {
  const api = field.context['api'] as ApiService;

  const value = await firstValueFrom(api.GetPolicy());

  const editorField = field.get(['@aclContent'])!;
  editorField.form.control!.updateValue(JSON.parse(value.policy ?? '{}'));
}
export const ACLPageDefine = v.object({
  acl: v.pipe(
    v.union([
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
      submit: v.pipe(
        NFCSchema,
        setComponent('input-button'),
        actions.inputs.patch({ type: 'submit', color: 'primary' }),
        actions.inputs.patchAsync({
          clicked: (field) => {
            return async () => {
              const api = field.context['api'] as ApiService;
              const toast = field.context['toast'] as ToastService;
              const editorField = field.get(['@aclContent'])!;
              const content = editorField.form.control!.value;
              const policy = JSON.stringify(content);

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
    actions.class.top('flex gap-2 justify-end'),
  ),
});
