import * as v from 'valibot';
import {
  asControl,
  formConfig,
  hideWhen,
  NFCSchema,
  setAlias,
  setComponent,
} from '@piying/view-angular-core';
import { computed, effect, untracked } from '@angular/core';
import { actions } from '@piying/view-angular';
import { combineLatest, filter, firstValueFrom, map, startWith } from 'rxjs';
import {
  CheckboxService,
  SortService,
  TableExpandService,
  TableResourceService,
} from '@piying-lib/angular-daisyui/extension';
import { ApiService } from '../../service/api.service';
import { NodeItem } from '../../../api/item.type';
import { DialogService } from '../../service/dialog.service';
import { metadataList } from '@piying/valibot-visit';
import { localRequest } from '../../util/local-request';
import { formatDatetimeToStr } from '../../util/time-to-str';
import { toObservable } from '@angular/core/rxjs-interop';
import { LeftTitleAction } from '../../define/left-title';
import { PickerTimeRangeDefine } from '../../define/picker-time-range';
import { timeInRange } from '../../util/time-in-range';
import { union } from 'es-toolkit';
import { timeCompare } from '../../util/time';
import { ConfirmService } from '../../service/confirm.service';
import { deepEqual } from 'fast-equals';
const newDate = new Date();
const ExpireNodeDefine = v.pipe(
  v.object({
    disableExpiry: v.pipe(
      v.optional(v.boolean(), false),
      v.title($localize`:@@app.node.never-expire:never expire`),
    ),
    expiry: v.pipe(
      v.optional(v.string(), newDate.toISOString()),
      setComponent('date'),
      v.title($localize`:@@app.common.expiration:expiration`),
      formConfig({
        transformer: {
          toModel(value) {
            return value.toISOString();
          },
        },
      }),
    ),
  }),
);
const RenameNodeDefine = v.pipe(
  v.object({
    name: v.pipe(v.string(), v.title($localize`:@@app.common.name:name`)),
  }),
);
const ROSTRLabelWrapper = metadataList<any>([
  actions.class.top('[&_label]:w-30'),
  actions.wrappers.set(['label-wrapper']),
  actions.props.patch({
    labelPosition: 'left',
  }),
]);
const registerMethodList = [
  'REGISTER_METHOD_UNSPECIFIED',
  'REGISTER_METHOD_AUTH_KEY',
  'REGISTER_METHOD_CLI',
  'REGISTER_METHOD_OIDC',
].map((item) => {
  return {
    label: item.slice('REGISTER_METHOD_'.length),
    value: item,
  };
});
const FilterCondition = v.pipe(
  v.object({
    params: v.pipe(
      v.object({
        givenName: v.pipe(
          v.optional(v.string()),
          v.title($localize`:@@app.common.name:name`),
          LeftTitleAction,
        ),
        ip: v.pipe(
          v.optional(v.string()),
          v.title($localize`:@@app.common.ip:ip`),
          LeftTitleAction,
        ),
        createdAt: v.pipe(
          v.optional(PickerTimeRangeDefine),
          v.title($localize`:@@app.common.created-at:createdAt`),
          LeftTitleAction,
        ),
        lastSeen: v.pipe(
          v.optional(PickerTimeRangeDefine),
          v.title($localize`:@@app.common.last-seen:lastSeen`),
          LeftTitleAction,
        ),
        registerMethod: v.pipe(
          v.optional(v.string()),
          setComponent('select'),
          actions.class.component('min-w-20'),
          actions.inputs.patch({
            options: registerMethodList,
          }),
          v.title($localize`:@@app.common.last-seen:lastSeen`),
          LeftTitleAction,
        ),
      }),
      formConfig({ updateOn: 'submit' }),
      actions.wrappers.set(['div']),
      actions.class.top('flex min-w-0 flex-col gap-4 max-sm:basis-full sm:flex-row'),
      setAlias('filterParams'),
    ),
    __flex: v.pipe(NFCSchema, setComponent('div'), actions.class.top('flex-1 max-sm:hidden')),
    reset: v.pipe(
      NFCSchema,
      setComponent('input-button'),
      actions.inputs.patch({ type: 'reset', color: 'error' }),
      actions.inputs.patchAsync({
        clicked: (field) => {
          return () => {
            const result = field.get(['..', 'params'])!.form.control!;
            result.reset();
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
          return () => {
            const result = field.get(['..', 'params'])!.form.control!;
            result.emitSubmit();
            field.injector.get(TableResourceService).setParams('query', result.value);
          };
        },
      }),
    ),
  }),
  actions.wrappers.set(['div']),
  actions.class.top('flex flex-wrap items-center gap-2'),
);
// todo dynamic
const ROStrItemDefine = v.pipe(NFCSchema, setComponent('common-data'), ROSTRLabelWrapper);
const BatchAddDefine = v.pipe(
  v.object({
    nodeTag: v.pipe(
      v.array(v.string()),
      setComponent('node-tag'),
      asControl(),
      actions.class.top('[&_label]:w-30'),
      v.title($localize`:@@app.node.tags:tags`),
      actions.wrappers.set(['label-wrapper']),
      actions.props.patch({
        labelPosition: 'left',
      }),
    ),
  }),
);
export const NodeItemPageDefine = v.pipe(
  v.object({
    query: FilterCondition,
    table: v.pipe(
      NFCSchema,
      setAlias('table'),
      setComponent('table'),

      actions.inputs.patchAsync({
        define: () => {
          return {
            row: {
              head: [
                {
                  columns: [
                    'expand',
                    'checkbox',
                    'online',
                    'id',
                    'givenName',
                    'registerMethod',
                    'expiry',
                    'lastSeen',
                    'createdAt',
                    'actions',
                  ],
                },
              ],
              body: [
                {
                  define: v.pipe(v.tuple([]), setComponent('tr')),
                  columns: [
                    'expand',
                    'checkbox',
                    'online',
                    'id',
                    'givenName',
                    'registerMethod',
                    'expiry',
                    'lastSeen',
                    'createdAt',
                    'actions',
                  ],
                },
                { define: v.pipe(v.tuple([]), setComponent('tr')), columns: ['extra'] },
              ],
            },
            columns: {
              checkbox: {
                head: v.pipe(
                  v.boolean(),
                  setComponent('checkbox'),
                  actions.wrappers.set(['td', 'table-checkbox-all']),
                ),
                body: v.pipe(
                  v.boolean(),
                  setComponent('checkbox'),
                  actions.wrappers.set(['td', 'table-checkbox-body']),
                ),
              },
              expand: {
                head: ' ',
                body: v.pipe(
                  NFCSchema,
                  setComponent('table-expand-cell'),
                  actions.wrappers.set(['td']),
                ),
              },
              id: {
                head: v.pipe(
                  NFCSchema,
                  setComponent('common-data'),
                  actions.inputs.patch({ content: 'id' }),
                  actions.wrappers.set(['td', 'sort-header']),
                  actions.props.patch({
                    key: 'id',
                  }),
                ),
                body: (data: NodeItem) => {
                  return data.id;
                },
              },
              givenName: {
                head: v.pipe(
                  NFCSchema,
                  setComponent('common-data'),
                  actions.inputs.patch({ content: 'givenName' }),
                  actions.wrappers.set(['td', 'sort-header']),
                  actions.props.patch({
                    key: 'givenName',
                  }),
                ),
                body: v.pipe(
                  NFCSchema,
                  setComponent('common-data'),
                  actions.inputs.patchAsync({
                    content: ({ context }) =>
                      computed(() => (context.item$() as NodeItem).givenName ?? ''),
                  }),
                  actions.wrappers.patchAsync('td', [
                    actions.attributes.patchAsync({
                      class: () => computed(() => 'max-w-64 truncate'),
                      title: ({ context }) =>
                        computed(() => (context.item$() as NodeItem).givenName ?? ''),
                    }),
                  ]),
                ),
              },
              createdAt: {
                head: v.pipe(
                  NFCSchema,
                  setComponent('common-data'),
                  actions.inputs.patch({ content: $localize`:@@app.common.created-at:createdAt` }),
                  actions.wrappers.set(['td', 'sort-header']),
                  actions.props.patch({
                    key: 'createdAt',
                  }),
                ),
                body: (data: NodeItem) => {
                  return formatDatetimeToStr(data.createdAt);
                },
              },
              lastSeen: {
                head: v.pipe(
                  NFCSchema,
                  setComponent('common-data'),
                  actions.inputs.patch({ content: 'lastSeen' }),
                  actions.wrappers.set(['td', 'sort-header']),
                  actions.props.patch({
                    key: 'lastSeen',
                  }),
                ),
                body: (data: NodeItem) => {
                  return formatDatetimeToStr(data.lastSeen);
                },
              },
              expiry: {
                head: $localize`:@@app.node.valid:valid`,
                body: (data: NodeItem) => {
                  if (!data.expiry) {
                    return '✔️';
                  }
                  const icon = timeCompare(data.expiry) ? '✔️' : '❌';
                  return `${icon} ${formatDatetimeToStr(data.expiry)}`;
                },
              },
              online: {
                head: ' ',
                body: v.pipe(
                  NFCSchema,
                  setComponent('status'),
                  actions.wrappers.set(['td']),
                  actions.inputs.patch({ content: '' }),
                  actions.inputs.patchAsync({
                    color: ({ context }) => {
                      return computed(() =>
                        (context.item$() as NodeItem).online ? 'success' : 'error',
                      );
                    },
                  }),
                ),
              },
              registerMethod: {
                head: 'registerMethod',
                body: v.pipe(
                  NFCSchema,
                  setComponent('badge'),
                  actions.wrappers.set(['td']),
                  actions.inputs.patch({
                    color: 'secondary',
                  }),
                  actions.inputs.patchAsync({
                    content: ({ context }) => {
                      return computed(() => {
                        const method = (context.item$() as NodeItem).registerMethod;
                        if (!method) {
                          return 'NONE';
                        } else {
                          //REGISTER_METHOD_
                          return method.slice(16);
                        }
                      });
                    },
                  }),
                ),
              },

              actions: {
                head: ' ',
                body: v.pipe(
                  v.object({
                    rename: v.pipe(
                      NFCSchema,
                      setComponent('button'),
                      actions.inputs.patch({
                        content: { icon: { fontIcon: 'edit' } },
                        shape: 'circle',
                        size: 'sm',
                      }),
                      actions.inputs.patchAsync({
                        clicked: (field) => {
                          return async () => {
                            const dialog: DialogService = field.context['dialog'];
                            const item = field.context['item$']() as NodeItem;
                            dialog.openDialog({
                              title: $localize`:@@app.node.rename-title:change givenName`,
                              schema: RenameNodeDefine,
                              applyValue: async (value) => {
                                const api: ApiService = field.context['api'];
                                await firstValueFrom(api.RenameNode(item.id!, value.name));
                                field.injector.get(TableResourceService).needUpdate();
                              },
                            });
                          };
                        },
                      }),
                    ),
                    expire: v.pipe(
                      NFCSchema,
                      setComponent('button'),
                      actions.inputs.patch({
                        content: { icon: { fontIcon: 'update_disabled' } },
                        shape: 'circle',
                        size: 'sm',
                      }),
                      actions.class.top('text-error'),
                      actions.inputs.patchAsync({
                        clicked: (field) => {
                          return async () => {
                            const dialog: DialogService = field.context['dialog'];
                            const item = field.context['item$']() as NodeItem;
                            dialog.openDialog({
                              title: $localize`:@@app.node.expire-title:ExpireNode`,
                              schema: v.pipe(ExpireNodeDefine),
                              applyValue: async (value) => {
                                const api: ApiService = field.context['api'];
                                await firstValueFrom(
                                  api.ExpireNode(
                                    item.id!,
                                    value.disableExpiry
                                      ? { disableExpiry: true }
                                      : { expiry: value.expiry },
                                  ),
                                );
                                field.injector.get(TableResourceService).needUpdate();
                              },
                            });
                          };
                        },
                      }),
                    ),

                    delete: v.pipe(
                      NFCSchema,
                      setComponent('button'),
                      actions.inputs.patch({
                        content: { icon: { fontIcon: 'delete' } },
                        shape: 'circle',
                        size: 'sm',
                      }),
                      actions.class.top('text-error'),
                      actions.inputs.patchAsync({
                        clicked: (field) => {
                          return async () => {
                            const api: ApiService = field.context['api'];
                            const item = field.context['item$']() as NodeItem;
                            await firstValueFrom(api.DeleteNode(item.id!));
                            field.injector.get(TableResourceService).needUpdate();
                          };
                        },
                      }),
                    ),
                  }),
                  actions.wrappers.set([
                    'td',
                    { type: 'div', attributes: { class: 'flex gap-2' } },
                  ]),
                ),
              },

              extra: {
                body: v.pipe(
                  v.object({
                    nodeTag: v.pipe(
                      v.array(v.string()),
                      setComponent('node-tag'),
                      asControl(),
                      actions.class.top('[&_label]:w-30'),
                      v.title($localize`:@@app.node.tags:tags`),
                      actions.wrappers.set(['label-wrapper']),
                      actions.props.patch({
                        labelPosition: 'left',
                      }),
                    ),
                    machineKey: v.pipe(
                      ROStrItemDefine,
                      v.title($localize`:@@app.node.machine-key:machineKey`),
                      actions.inputs.patchAsync({
                        content: (field) => {
                          return computed(() => field.context['item$']().machineKey);
                        },
                      }),
                    ),
                    discoKey: v.pipe(
                      ROStrItemDefine,
                      v.title($localize`:@@app.node.disco-key:discoKey`),
                      actions.inputs.patchAsync({
                        content: (field) => {
                          return computed(() => field.context['item$']().discoKey);
                        },
                      }),
                    ),
                    name: v.pipe(
                      ROStrItemDefine,
                      v.title($localize`:@@app.common.name:name`),
                      actions.inputs.patchAsync({
                        content: (field) => {
                          return computed(() => field.context['item$']().name);
                        },
                      }),
                    ),
                    ipAddresses: v.pipe(
                      v.array(v.pipe(v.string(), setComponent('common-data'))),
                      setComponent('ul'),
                      v.title($localize`:@@app.node.ip-addresses:ipAddresses`),
                      ROSTRLabelWrapper,
                    ),
                    routes: v.pipe(
                      NFCSchema,
                      setComponent('node-router'),
                      v.title($localize`:@@app.node.routes:routes`),
                      ROSTRLabelWrapper,
                    ),
                    user: v.pipe(
                      ROStrItemDefine,
                      v.title($localize`:@@app.common.user:user`),
                      actions.inputs.patchAsync({
                        content: (field) => {
                          return computed(() => {
                            const item = field.context['item$']() as NodeItem;
                            return (item.user?.displayName || item.user?.name) ?? '';
                          });
                        },
                      }),
                    ),
                  }),

                  actions.hooks.merge({
                    allFieldsResolved: (field) => {
                      effect(
                        (fn) => {
                          const item = field.context!['item$']() as NodeItem;

                          field.form.control!.updateValue({
                            nodeTag: item.tags,
                            ipAddresses: item.ipAddresses,
                          });
                          field.form.control?.markAllAsUntouched();
                          const api: ApiService = field.context['api'];
                          untracked(() => {
                            const nodeTagField = field.get(['nodeTag'])!;
                            const ref = nodeTagField.form
                              .control!.valueChanges.pipe(
                                filter(
                                  () =>
                                    nodeTagField.form.control!.touched &&
                                    nodeTagField.form.control!.valid,
                                ),
                              )
                              .subscribe(async (value) => {
                                await firstValueFrom(api.SetTags(item.id!, { tags: value }));
                              });
                            fn(() => {
                              ref.unsubscribe();
                            });
                          });
                        },
                        { injector: field.injector },
                      );
                    },
                  }),
                  actions.wrappers.set([
                    {
                      type: 'td',
                      attributes: {
                        colspan: '8',
                      },
                    },
                    { type: 'div', attributes: { class: 'flex flex-col gap-4' } },
                  ]),
                  hideWhen({
                    listen(fn, field) {
                      const sm = field.injector.get(TableExpandService).selectionModel$$;
                      return combineLatest([
                        toObservable(field.context['item$'], {
                          injector: field.injector,
                        }),
                        sm,
                      ]).pipe(
                        map(([item, sm]) => {
                          return !sm.isSelected(item);
                        }),
                        startWith(true),
                      );
                    },
                  }),
                ),
              },
            },
          };
        },
        data: (field) => {
          return field.injector.get(TableResourceService).list$$;
        },
      }),
    ),

    bottom: v.pipe(
      v.object({
        batch: v.pipe(
          v.tuple([
            v.pipe(
              NFCSchema,
              setComponent('button'),
              actions.inputs.patch({
                content: {
                  title: $localize`:@@app.node.add-tag:addTag`,
                  icon: { fontIcon: 'add' },
                },
              }),
              actions.inputs.patchAsync({
                clicked: (field) => {
                  return () => {
                    const list = field.injector.get(CheckboxService).getSelected();
                    if (!list.length) {
                      return;
                    }
                    const dialog = field.injector.get(DialogService);
                    const api = field.injector.get(ApiService);
                    dialog.openDialog({
                      title: $localize`:@@app.node.batch-add-tag:Batch Add Tag`,
                      schema: BatchAddDefine,
                      applyValue: async (value) => {
                        for (const item of list) {
                          await firstValueFrom(
                            api.SetTags(item.id!, {
                              tags: union(item.tags ?? [], value.nodeTag),
                            }),
                          );
                        }
                        const status = field.injector.get(TableResourceService);
                        status.needUpdate();
                      },
                    });
                  };
                },
              }),
            ),
            v.pipe(
              NFCSchema,
              setComponent('button'),
              actions.inputs.patch({
                content: { icon: { fontIcon: 'update_disabled' } },
                shape: 'circle',
                size: 'sm',
              }),
              actions.class.top('text-error'),
              actions.inputs.patchAsync({
                clicked: (field) => {
                  return async () => {
                    const list = field.injector.get(CheckboxService).getSelected();
                    if (!list.length) {
                      return;
                    }
                    const dialog = field.injector.get(DialogService);
                    dialog.openDialog({
                      title: $localize`:@@app.common.expire:expire`,
                      schema: v.pipe(ExpireNodeDefine),
                      applyValue: async (value) => {
                        const api: ApiService = field.context['api'];
                        for (const item of list) {
                          await firstValueFrom(api.ExpireNode(item.id!, value));
                        }
                        field.injector.get(CheckboxService<NodeItem>).clear();
                        const status = field.injector.get(TableResourceService);
                        status.needUpdate();
                      },
                    });
                  };
                },
              }),
            ),
            v.pipe(
              NFCSchema,
              setComponent('button'),
              actions.inputs.patch({
                content: { icon: { fontIcon: 'delete' } },
                shape: 'circle',
                size: 'sm',
              }),
              actions.class.top('text-error'),
              actions.inputs.patchAsync({
                clicked: (field) => {
                  return async () => {
                    const checkbox = field.injector.get(CheckboxService<NodeItem>);
                    const list = checkbox.getSelected();

                    if (!list.length) {
                      return;
                    }
                    const confirm = field.injector.get(ConfirmService);
                    const result = await confirm.open({
                      title: $localize`:@@app.common.confirm:confirm`,
                      message: $localize`:@@app.node.batch-remove:Batch Remove`,
                      buttons: [
                        {
                          label: $localize`:@@app.common.close:close`,
                          close: async () => false,
                          class: 'btn-error',
                        },
                        {
                          label: $localize`:@@app.common.apply:apply`,
                          close: async () => true,
                          class: 'btn-primary',
                        },
                      ],
                    });
                    if (!result) {
                      return;
                    }
                    const api: ApiService = field.context['api'];
                    const tableBlock = field.get(['@table-block']);
                    tableBlock!.props.update((a) => {
                      return {
                        ...a,
                        isLoading: true,
                      };
                    });

                    for (const item of list) {
                      await firstValueFrom(api.DeleteNode(item.id!));
                    }
                    tableBlock!.props.update((a) => {
                      return {
                        ...a,
                        isLoading: false,
                      };
                    });
                    checkbox.clear();
                    const status = field.injector.get(TableResourceService);
                    status.needUpdate();
                  };
                },
              }),
            ),
          ]),
          actions.wrappers.patch(['div']),
          actions.class.top('flex gap-2 items-center'),
        ),
        // _: v.pipe(NFCSchema, setComponent('div')),
        page: v.pipe(
          NFCSchema,
          setComponent('pagination'),
          actions.class.top('mt-4 flex max-w-full flex-wrap justify-end'),
          actions.inputs.patch({
            value: {
              size: 10,
              index: 0,
            },
          }),
          actions.inputs.patchAsync({
            count: (field) => {
              return field.injector.get(TableResourceService).count$$;
            },
          }),
          actions.outputs.patchAsync({
            valueChange: (field) => {
              return (data) => {
                field.injector.get(TableResourceService).setParams('page', data);
              };
            },
          }),
        ),
      }),
      actions.wrappers.set(['div']),
      actions.class.top('flex flex-wrap items-center justify-between gap-2'),
    ),
  }),
  actions.wrappers.set([{ type: 'loading-wrapper' }]),
  actions.props.patchAsync({
    isLoading: (field) => field.injector.get(TableResourceService).isLoading$$,
  }),
  setAlias('table-block'),
  actions.providers.patch([CheckboxService, TableResourceService, SortService, TableExpandService]),
  actions.hooks.merge({
    allFieldsResolved: (field) => {
      field.injector.get(TableExpandService).init({ _multiple: true, compareWith: deepEqual });
      const sort = field.injector.get(SortService);
      sort.sortList.set(['createdAt', 'lastSeen', 'givenName', 'id']);
      sort.setInitValue({
        createdAt: -1,
      });
      sort.value$$.subscribe((value) => {
        field.injector.get(TableResourceService).setParams('sort', value);
      });
      field.injector.get(CheckboxService).init();

      const api = field.injector.get(ApiService);
      field.injector.get(TableResourceService).setParams('page', { size: 10, index: 0 });
      field.injector.get(TableResourceService).setRequest(
        localRequest(
          () => {
            return firstValueFrom(
              api.ListNodes().pipe(
                map((item) => {
                  const list = item.nodes ?? [];
                  return [list.length, list] as const;
                }),
              ),
            );
          },
          (item, queryParams: v.InferOutput<typeof FilterCondition>['params']) => {
            if (!queryParams) {
              return true;
            }

            let result = true;
            if (queryParams.givenName && item.givenName) {
              result = item.givenName.toLowerCase().includes(queryParams.givenName);
              if (!result) {
                return result;
              }
            }
            if (queryParams.createdAt && item.createdAt) {
              result = timeInRange(item.createdAt, queryParams.createdAt);
              if (!result) {
                return result;
              }
            }
            if (queryParams.lastSeen && item.lastSeen) {
              result = timeInRange(item.lastSeen, queryParams.lastSeen);
              if (!result) {
                return result;
              }
            }
            if (queryParams.ip && item.ipAddresses) {
              const ip = queryParams.ip.toLowerCase();
              result = item.ipAddresses.some((item) => item.toLowerCase().includes(ip));
              if (!result) {
                return result;
              }
            }
            if (queryParams.registerMethod) {
              result = item.registerMethod === queryParams.registerMethod;
              if (!result) {
                return result;
              }
            }
            return result;
          },
        ),
      );
    },
  }),
);
