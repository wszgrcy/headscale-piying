import * as v from 'valibot';
import { NFCSchema, setAlias, setComponent } from '@piying/view-angular-core';
import { actions } from '@piying/view-angular';
import { Clipboard } from '@angular/cdk/clipboard';
import { ApiService } from '../../service/api.service';
import { ToastService } from '../../service/toast.service';
import { firstValueFrom, map } from 'rxjs';
import { ActivatedRoute, Router } from '@angular/router';

export const NodeRegistryDefine = v.pipe(
  v.object({
    form: v.pipe(
      v.object({
        user: v.pipe(
          v.string(),
          setComponent('editable-select'),
          actions.inputs.patch({
            filterEnable: true,
          }),
          actions.inputs.patchAsync({
            options: (field) => {
              const api: ApiService = field.context['api'];
              return api.ListUsers().pipe(
                map((item) => {
                  const list = item.users ?? [];
                  return list.map((item) => {
                    return {
                      label: item.displayName || item.name,
                      value: item.name,
                    };
                  });
                }),
              );
            },
          }),
          v.title($localize`:@@app.common.user:user`),
          actions.wrappers.set(['label-wrapper']),
          actions.props.patch({
            labelPosition: 'left',
          }),
        ),
        key: v.pipe(
          v.string(),
          actions.hooks.merge({
            allFieldsResolved: (field) => {
              const activatedRoute: ActivatedRoute = field.context['activatedRoute'];
              setTimeout(() => {
                field.form.control!.updateValue(activatedRoute.snapshot.params['key']);
              }, 0);
            },
          }),
          v.title($localize`:@@app.register.key:key`),
          actions.props.patch({
            labelPosition: 'left',
          }),
          actions.class.top('w-full *:last:w-full'),
          actions.class.component('w-full'),
        ),
      }),
      setAlias('form'),
    ),
    bottom: v.pipe(
      v.object({
        copy: v.pipe(
          NFCSchema,
          setComponent('button'),
          actions.inputs.patch({
            content: {
              icon: { fontIcon: 'content_copy' },
              title: $localize`:@@app.common.copy:copy`,
            },
            color: 'neutral',
          }),
          actions.inputs.patchAsync({
            clicked: (field) => {
              return () => {
                const formField = field.get(['@form'])!;
                const key: string = formField.form.control!.value['key'] ?? '';
                const ok = field.injector.get(Clipboard).copy(key);
                field
                  .injector.get(ToastService)
                  .add(ok ? $localize`:@@app.common.copy-success:Copy Success` : $localize`:@@app.common.copy-failed:Copy Failed`, {
                    type: ok ? 'success' : 'error',
                  });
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
              const tableField = field.get(['@form'])!;

              return async () => {
                const api: ApiService = field.context['api'];
                await firstValueFrom(api.RegisterNode(tableField.form.control!.value));
                const router: Router = field.context['router'];
                return router.navigateByUrl('/node');
              };
            },
            disabled: (field) => {
              const tableField = field.get(['@form'])!;
              return tableField.form.control!.statusChanges.pipe(
                map(() => {
                  return tableField.form.control!.invalid;
                }),
              );
            },
          }),
        ),
      }),
      actions.wrappers.set(['div']),
      actions.class.top('flex gap-2 justify-end'),
    ),
  }),
  actions.wrappers.patch([
    {
      type: 'div',
      attributes: { class: 'h-full w-full flex items-center justify-center p-4' },
    },
    {
      type: 'fieldset',
      attributes: { class: 'bg-base-200 border-base-300 rounded-box  border p-4  w-lg max-w-full' },
    },
  ]),
  v.title($localize`:@@app.register.title:Register Node`),
);
