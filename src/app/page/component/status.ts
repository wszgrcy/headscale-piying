import * as v from 'valibot';
import { actions, NFCSchema, setComponent } from '@piying/view-angular-core';
import { AccountService } from '../../service/account.service';
import { LocalSaveService } from '../../service/local-save.service';
import { ApiService } from '../../service/api.service';
export const StatusDefine = v.pipe(
  v.object({
    prefix: v.pipe(
      NFCSchema,
      setComponent('common-data'),
      actions.inputs.patchAsync({
        content: (field) => {
          const ls: LocalSaveService = field.context['localSave'];
          return ls.prefix$$;
        },
      }),
      v.title($localize`:@@app.login.server-url:server_url`),
      actions.wrappers.set(['label-wrapper', 'div']),
      actions.props.patch({ labelPosition: 'left' }),

      actions.class.top('w-full *:last:w-full gap-4 max-sm:flex-col max-sm:items-start'),
      actions.class.component('w-full min-w-0 break-all'),
    ),
    apiKey: v.pipe(
      NFCSchema,
      setComponent('common-data'),
      actions.inputs.patchAsync({
        content: (field) => {
          const ls: LocalSaveService = field.context['localSave'];
          return ls.key$$();
        },
      }),
      v.title($localize`:@@app.login.api-key:apiKey`),
      actions.wrappers.set(['label-wrapper', 'div']),
      actions.props.patch({ labelPosition: 'left' }),
      actions.class.top('w-full *:last:w-full gap-4 max-sm:flex-col max-sm:items-start'),
      actions.class.component('w-full min-w-0 break-all'),
    ),
    status: v.pipe(
      v.object({
        databaseConnectivity: v.pipe(
          NFCSchema,
          setComponent('common-data'),
          actions.wrappers.set(['label-wrapper', 'div']),
          actions.props.patch({ labelPosition: 'left' }),
          actions.class.top('gap-4 max-sm:flex-col max-sm:items-start'),

          v.title($localize`:@@app.status.database-connectivity:databaseConnectivity`),
          actions.inputs.patch({ content: '' }),
        ),
      }),
      actions.hooks.merge({
        allFieldsResolved: (field) => {
          const api: ApiService = field.context['api'];
          api.Health().subscribe((result) => {
            field.get(['databaseConnectivity'])!.inputs.update((value) => {
              return {
                ...value,
                content: result.databaseConnectivity,
              };
            });
          });
        },
      }),
    ),
    __button: v.pipe(
      NFCSchema,
      setComponent('button'),
      actions.inputs.patch({ content: $localize`:@@app.status.logout:Logout`, color: 'primary' }),
      actions.inputs.patchAsync({
        clicked: (field) => {
          return () => {
            return (field.context['account'] as AccountService).logout();
          };
        },
      }),
    ),
  }),
  actions.wrappers.set(['fieldset']),
  actions.class.top('p-4 sm:p-6'),
);
