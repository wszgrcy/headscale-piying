import * as v from 'valibot';
import {
  _PiResolvedCommonViewFieldConfig,
  actions,
  asControl,
  NFCSchema,
  renderConfig,
  setAlias,
  setComponent,
} from '@piying/view-angular-core';
import { SourceOption } from '../component/source-picker/type';
import ms from 'ms';
import { AclService } from '../component/wrapper/acl-service/service';
import { computed } from '@angular/core';
export const IP_CIDR_REGEX: RegExp =
  /^(?:(?:[1-9]|1\d|2[0-4])?\d|25[0-5])(?:\.(?:(?:[1-9]|1\d|2[0-4])?\d|25[0-5])){3}\/(?:\d|[1|2]\d|3[0-2])$|^(?:(?:[\da-f]{1,4}:){7}[\da-f]{1,4}|(?:[\da-f]{1,4}:){1,7}:|(?:[\da-f]{1,4}:){1,6}:[\da-f]{1,4}|(?:[\da-f]{1,4}:){1,5}(?::[\da-f]{1,4}){1,2}|(?:[\da-f]{1,4}:){1,4}(?::[\da-f]{1,4}){1,3}|(?:[\da-f]{1,4}:){1,3}(?::[\da-f]{1,4}){1,4}|(?:[\da-f]{1,4}:){1,2}(?::[\da-f]{1,4}){1,5}|[\da-f]{1,4}:(?::[\da-f]{1,4}){1,6}|:(?:(?::[\da-f]{1,4}){1,7}|:)|fe80:(?::[\da-f]{0,4}){0,4}%[\da-z]+|::(?:f{4}(?::0{1,4})?:)?(?:(?:25[0-5]|(?:2[0-4]|1?\d)?\d)\.){3}(?:25[0-5]|(?:2[0-4]|1?\d)?\d)|(?:[\da-f]{1,4}:){1,4}:(?:(?:25[0-5]|(?:2[0-4]|1?\d)?\d)\.){3}(?:25[0-5]|(?:2[0-4]|1?\d)?\d))\/(?:\d|[1-9]\d|1(?:[0|1]\d|2[0-8]))$/iu;
const IpDefine = v.pipe(v.string(), v.ip());
const CidrDefine = v.pipe(
  v.string(),
  v.check((value) => {
    return IP_CIDR_REGEX.test(value);
  }),
);
function createSourceListDefine(
  optionListFn: (field: _PiResolvedCommonViewFieldConfig) => SourceOption[],
  usePort?: boolean,
) {
  return v.pipe(
    v.string(),
    setComponent('picker-ref'),
    actions.inputs.patch({
      changeClose: true,
    }),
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
          content: () => {
            return {
              icon: { fontIcon: 'add' },
            };
          },
        }),
      ),
      content: v.pipe(
        v.any(),
        setComponent('source-picker'),
        actions.inputs.patch({
          usePort: usePort,
        }),
        actions.inputs.patchAsync({
          options: (field) => {
            return optionListFn(field);
          },
        }),
      ),
    }),
  );
}
function getIpSource(service: AclService) {
  return {
    label: 'Ip',
    children$$: service.ipList$$,
    define: v.pipe(v.string(), v.ip()),
  };
}
function getCidrSource(service: AclService) {
  return {
    label: 'Cidr',
    children$$: service.routes$$,
    define: v.pipe(
      v.string(),
      v.check((value) => {
        return IP_CIDR_REGEX.test(value);
      }),
    ),
  };
}
function getTagSource(service: AclService) {
  return {
    label: 'Tag',
    prefix: 'tag:',
    children$$: service.tagList$$,
    define: v.string(),
  };
}
const SrcList: (field: _PiResolvedCommonViewFieldConfig) => SourceOption[] = (field) => {
  const service = field.injector.get(AclService);

  return [
    { value: '*', label: 'Any' },
    { label: 'User', children$$: service.users$$ },
    { label: 'Group', children$$: service.groups$$ },
    getIpSource(service),
    getCidrSource(service),
    {
      label: 'Host',
      children$$: service.hosts$$,
    },
    getTagSource(service),
    {
      label: 'Autogroup',
      // src 允许: member/tagged/danger-all (v2: validateAutogroupForSrc)
      children: [
        { value: 'autogroup:member' },
        { value: 'autogroup:tagged' },
        { value: 'autogroup:danger-all' },
      ],
    },
  ];
};
const TagOwnerList: (field: _PiResolvedCommonViewFieldConfig) => SourceOption[] = (field) => {
  const service = field.injector.get(AclService);

  return [
    { label: 'User', children$$: service.users$$ },
    // todo 应该需要先定义
    { label: 'Group', children$$: service.groups$$ },
    getTagSource(service),
  ];
};

// todo dst是host:port,所以之间选择不行
const DstList: (field: _PiResolvedCommonViewFieldConfig) => SourceOption[] = (field) => {
  const service = field.injector.get(AclService);

  return [
    { value: '*', label: 'Any' },
    { label: 'User', children$$: service.users$$ },
    { label: 'Group', children$$: service.groups$$ },
    getIpSource(service),
    getCidrSource(service),
    {
      label: 'Host',
      children$$: service.hosts$$,
    },
    getTagSource(service),
    {
      label: 'Autogroup',
      // v2 dst 仅接受: internet/member/tagged/self
      children: [
        { value: 'autogroup:internet' },
        { value: 'autogroup:member' },
        { value: 'autogroup:tagged' },
        { value: 'autogroup:self' },
      ],
    },
  ];
};

const SSHSrcList: (field: _PiResolvedCommonViewFieldConfig) => SourceOption[] = (field) => {
  const service = field.injector.get(AclService);
  // v2 ssh src 允许 Username/Group/Tag/AutoGroup (types.go SSHSrcAliases.UnmarshalJSON)
  return [
    { label: 'User', children$$: service.users$$ },
    { label: 'Group', children$$: service.groups$$ },
    getTagSource(service),
    {
      label: 'Autogroup',
      // v2 ssh src 仅接受 member/tagged (self 是 dst 专用)
      children: [{ value: 'autogroup:member' }, { value: 'autogroup:tagged' }],
    },
  ];
};
const SSHDstList: (field: _PiResolvedCommonViewFieldConfig) => SourceOption[] = (field) => {
  const service = field.injector.get(AclService);
  // v2 ssh dst 仅接受 User/Tag/Autogroup, Host 会被后端拒绝 (ErrSSHDestinationHostAlias)
  return [
    { label: 'User', children$$: service.users$$ },
    getTagSource(service),
    {
      label: 'Autogroup',
      // v2 ssh dst 接受 member/tagged/self
      children: [
        { value: 'autogroup:member' },
        { value: 'autogroup:tagged' },
        { value: 'autogroup:self' },
      ],
    },
  ];
};
const SSHUsersList: (field: _PiResolvedCommonViewFieldConfig) => SourceOption[] = (field) => {
  const service = field.injector.get(AclService);
  return [
    {
      label: 'User',
      children$$: service.username$$,
      // v2 移除了 "*" 通配用户
      define: v.pipe(
        v.string(),
        v.check((item) => item !== '*', 'wildcard "*" is not supported as ssh user, list users explicitly'),
      ),
    },
    getTagSource(service),
    {
      label: 'Autogroup',
      children: [{ value: 'autogroup:nonroot' }],
    },
  ];
};
const NodeAttrTargetList: (field: _PiResolvedCommonViewFieldConfig) => SourceOption[] = (field) => {
  const service = field.injector.get(AclService);
  // v2 nodeAttrs target 与 acls.src 同源, 但 autogroup 仅允许 member/tagged (validateAutogroupForNodeAttrs)
  return [
    { value: '*', label: 'Any' },
    { label: 'User', children$$: service.users$$ },
    { label: 'Group', children$$: service.groups$$ },
    getIpSource(service),
    getCidrSource(service),
    {
      label: 'Host',
      children$$: service.hosts$$,
    },
    getTagSource(service),
    {
      label: 'Autogroup',
      children: [{ value: 'autogroup:member' }, { value: 'autogroup:tagged' }],
    },
  ];
};
// tailscale.com/cap 下的常用能力短名, 支持 nextdns:<profile> 等自定义前缀, 所以允许自由输入
const NODE_ATTR_CAP_OPTIONS = [
  'randomize-client-port',
  'disable-relay-server',
  'disable-captive-portal-detection',
  'magicdns-aaaa',
  'nextdns:no-device-info',
  'drive:share',
  'drive:access',
];
const NodeAttrCapList: (field: _PiResolvedCommonViewFieldConfig) => SourceOption[] = () => [
  {
    label: 'Cap',
    children: NODE_ATTR_CAP_OPTIONS.map((cap) => ({ value: cap })),
    // 静态列表之外的自定义 cap (如 nextdns:abc123) 通过自定义输入进入
    define: v.string(),
  },
];
export const ACLSchema = v.pipe(
  v.looseObject({
    hosts: v.pipe(
      v.optional(
        v.pipe(
          v.record(
            v.pipe(
              v.string(),
              v.minLength(1),
              actions.attributes.patch({ placeholder: 'host' }),
              v.title('host'),
              actions.props.patch({
                floating: true,
                labelInline: true,
              }),
              v.check((item) => {
                return !item.includes('@');
              }, 'The human-friendly hostname cannot include the character @.'),
              v.check((item) => {
                return !item.includes(':');
              }, 'The human-friendly hostname cannot include the character : (IPv6 hosts are not allowed).'),
            ),
            v.pipe(
              v.union([IpDefine, CidrDefine]),
              asControl(),
              setComponent('editable-select'),
              actions.inputs.patchAsync({
                options: (field) => {
                  const service = field.injector.get(AclService);
                  return computed(() => {
                    return [...service.ipList$$(), ...service.routes$$()];
                  });
                },
              }),
              actions.inputs.patch({ emptyContent: '[ip/cidr]', inputEnable: true }),
              actions.wrappers.patch(['label-wrapper']),
              v.title('ip/cidr'),
              actions.props.patch({
                labelPosition: 'left',
              }),
            ),
          ),
          setComponent('edit-group'),
        ),
      ),
      v.title('hosts'),
      actions.wrappers.patch(['fieldset']),
      actions.class.top('bg-base-200 border-base-300 rounded-box w-xs border p-4'),
    ),
    groups: v.pipe(
      v.optional(
        v.pipe(
          v.record(
            v.pipe(
              v.string(),
              v.transform((input) => {
                return `group:${input}`;
              }),
              actions.attributes.patch({ placeholder: 'name' }),
              actions.class.top('min-w-20'),
              v.title('name'),
              actions.props.patch({
                floating: true,
                labelInline: true,
              }),
            ),
            v.pipe(
              v.array(
                v.pipe(
                  v.string(),
                  setComponent('editable-select'),
                  actions.inputs.patch({ filterEnable: true, emptyContent: '[User]' }),
                  actions.inputs.patchAsync({
                    options: (field) => {
                      return field.injector.get(AclService).users$$;
                    },
                  }),
                ),
              ),
              setComponent('column-group'),
              v.title('users'),
              actions.wrappers.patch(['label-wrapper']),
              actions.props.patch({
                labelPosition: 'left',
              }),
            ),
          ),
          // todo 更新kv定义
          setComponent('edit-group'),
        ),
      ),
      v.title('groups'),
      actions.wrappers.patch(['fieldset']),
      actions.class.top('bg-base-200 border-base-300 rounded-box w-xs border p-4'),
    ),
    // 有
    acls: v.pipe(
      v.optional(
        v.array(
          v.looseObject({
            action: v.pipe(v.literal('accept'), renderConfig({ hidden: true }), setComponent('')),
            src: v.pipe(
              v.array(v.pipe(v.string(), setComponent('editable-badge'))),
              setComponent('column-group'),
              actions.inputs.patch({
                addDefine: createSourceListDefine(SrcList),
              }),
              actions.wrappers.set(['label-wrapper']),
              actions.props.patch({
                labelPosition: 'left',
              }),
              v.title('src'),
            ),
            dst: v.pipe(
              v.array(v.pipe(v.string(), setComponent('editable-badge'))),
              setComponent('column-group'),
              actions.inputs.patch({
                addDefine: createSourceListDefine(DstList, true),
              }),
              actions.wrappers.set(['label-wrapper']),
              actions.props.patch({
                labelPosition: 'left',
              }),
              v.title('dst'),
            ),
            proto: v.pipe(
              v.optional(
                v.union([
                  v.string(),
                  v.picklist([
                    'icmp',
                    'igmp',
                    'ipv4',
                    'ip-in-ip',
                    'tcp',
                    'egp',
                    'igp',
                    'udp',
                    'gre',
                    'esp',
                    'ah',
                    'sctp',
                    'ipv6-icmp',
                    'fc',
                  ]),
                ]),
              ),
              setComponent('editable-select'),
              asControl(),
              actions.class.component('min-w-20'),
              actions.inputs.patch({
                inputEnable: true,
                inputPlaceholder: 'Select Or Input',
                options: [
                  'icmp',
                  'igmp',
                  'ipv4',
                  'ip-in-ip',
                  'tcp',
                  'egp',
                  'igp',
                  'udp',
                  'gre',
                  'esp',
                  'ah',
                  'sctp',
                  'ipv6-icmp',
                  'fc',
                ],
              }),
              actions.wrappers.set(['label-wrapper']),
              actions.props.patch({
                labelPosition: 'left',
              }),
              v.title('proto'),
            ),
          }),
        ),
      ),
      actions.inputs.patch({
        defaultValue: () => {
          return {
            action: 'accept',
            src: [],
            dst: [],
          };
        },
      }),
      setComponent('row-group'),
      v.title('acls'),
      actions.wrappers.patch(['fieldset']),
      actions.class.top('bg-base-200 border-base-300 rounded-box w-xs border p-4'),
    ),
    ssh: v.pipe(
      v.optional(
        v.array(
          v.looseObject({
            action: v.pipe(
              v.picklist(['accept', 'check']),
              actions.inputs.patchAsync({
                options: (field) => {
                  return computed(() => {
                    return field.props()['options'];
                  });
                },
              }),
              actions.wrappers.set(['label-wrapper']),
              actions.props.patch({
                labelPosition: 'left',
              }),
              v.title('action'),
            ),
            src: v.pipe(
              v.array(v.pipe(v.string(), setComponent('editable-badge'))),
              setComponent('column-group'),
              actions.inputs.patch({
                addDefine: createSourceListDefine(SSHSrcList),
              }),
              actions.wrappers.set(['label-wrapper']),
              actions.props.patch({
                labelPosition: 'left',
              }),
              v.title('src'),
            ),
            dst: v.pipe(
              v.array(v.pipe(v.string(), setComponent('editable-badge'))),
              setComponent('column-group'),
              actions.inputs.patch({
                addDefine: createSourceListDefine(SSHDstList),
              }),
              actions.wrappers.set(['label-wrapper']),
              actions.props.patch({
                labelPosition: 'left',
              }),
              v.title('dst'),
            ),
            users: v.optional(
              v.pipe(
                v.array(v.pipe(v.string(), setComponent('editable-badge'))),
                setComponent('column-group'),
                actions.inputs.patch({
                  addDefine: createSourceListDefine(SSHUsersList),
                }),
                actions.wrappers.set(['label-wrapper']),
                actions.props.patch({
                  labelPosition: 'left',
                }),
                v.title('users'),
              ),
            ),
            checkPeriod: v.pipe(
              v.optional(
                v.pipe(
                  v.string(),
                  // v2 后端按字符串解析: "always" 或 Go duration, 仅 action=check 合法, 上限 168h
                  v.check((item) => {
                    if (item === 'always') {
                      return true;
                    }
                    const msValue = ms(item as ms.StringValue);
                    return Number.isFinite(msValue) && msValue > 0 && msValue <= 168 * 3600 * 1000;
                  }, 'duration like 24h (0 < d <= 168h) or "always"'),
                ),
              ),
              v.title('checkPeriod'),
            ),
          }),
        ),
      ),
      setComponent('row-group'),
      v.title('ssh'),
      actions.wrappers.patch(['fieldset']),
      actions.class.top('bg-base-200 border-base-300 rounded-box w-xs border p-4'),
    ),

    tagOwners: v.pipe(
      v.optional(
        v.record(
          v.pipe(
            v.string(),
            // v2 要求 tag: 前缀后首字符为 ASCII 字母 (ErrTagNameMustStartWithLetter)
            v.check(
              (item) => /^[a-zA-Z]/.test(item),
              'tag name must start with an ASCII letter',
            ),
            v.transform((input) => {
              return `tag:${input}`;
            }),
            actions.attributes.patch({ placeholder: 'tag' }),
            v.title('tag'),
            actions.props.patch({
              floating: true,
              labelInline: true,
            }),
            actions.class.top('min-w-20'),
          ),
          v.pipe(
            v.array(v.pipe(v.string(), setComponent('editable-badge'))),
            setComponent('column-group'),
            actions.inputs.patch({
              addDefine: v.pipe(createSourceListDefine(TagOwnerList)),
            }),
            v.title('owners'),
            actions.props.patch({
              labelPosition: 'left',
            }),
            actions.wrappers.patch(['label-wrapper']),
          ),
        ),
      ),
      setComponent('edit-group'),
      v.title('tagOwners'),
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
                  actions.attributes.patch({ placeholder: 'cidr' }),
                  v.title('cidr'),
                  actions.props.patch({
                    floating: true,
                    labelInline: true,
                  }),
                  actions.class.top('min-w-20'),
                ),
                // todo 感觉应该用动态选择
                v.pipe(
                  v.array(v.pipe(v.string(), setComponent('editable-badge'))),
                  setComponent('column-group'),
                  actions.inputs.patch({
                    addDefine: createSourceListDefine(TagOwnerList),
                  }),
                ),
              ),
              setComponent('edit-group'),
              v.title('routes'),
              actions.wrappers.patch(['fieldset']),
              actions.class.top('bg-base-200 border-base-300 rounded-box w-xs border p-4'),
            ),
          ),
          exitNode: v.optional(
            v.pipe(
              v.array(v.pipe(v.string(), setComponent('editable-badge'))),
              setComponent('column-group'),
              actions.inputs.patch({
                addDefine: createSourceListDefine(TagOwnerList),
              }),
              v.title('exitNode'),
              actions.props.patch({ labelPosition: 'left' }),
              actions.wrappers.patch(['label-wrapper']),
            ),
          ),
        }),
      ),
      v.title('autoApprovers'),
      actions.wrappers.patch(['fieldset']),
      actions.class.top('bg-base-200 border-base-300 rounded-box w-xs border p-4'),
    ),
    // v0.29 新增: 顶层开关, 给每个节点打上 randomize-client-port 能力 (客户端随机 WireGuard 源端口)
    randomizeClientPort: v.pipe(
      v.optional(v.boolean(), false),
      v.title('randomizeClientPort'),
      actions.wrappers.set(['label-wrapper']),
      actions.props.patch({ labelPosition: 'left' }),
    ),
    // v0.29 新增: 按节点授予 tailscale 能力 (nodeAttrs), ipPool 等冷门字段请在 Editor 标签页手改 JSON
    nodeAttrs: v.pipe(
      v.optional(
        v.array(
          v.looseObject({
            target: v.pipe(
              v.array(v.pipe(v.string(), setComponent('editable-badge'))),
              setComponent('column-group'),
              actions.inputs.patch({
                addDefine: createSourceListDefine(NodeAttrTargetList),
              }),
              actions.wrappers.set(['label-wrapper']),
              actions.props.patch({
                labelPosition: 'left',
              }),
              v.title('target'),
            ),
            attr: v.pipe(
              v.array(v.pipe(v.string(), setComponent('editable-badge'))),
              setComponent('column-group'),
              actions.inputs.patch({
                addDefine: createSourceListDefine(NodeAttrCapList),
              }),
              actions.wrappers.set(['label-wrapper']),
              actions.props.patch({
                labelPosition: 'left',
              }),
              v.title('attr'),
            ),
          }),
        ),
      ),
      actions.inputs.patch({
        defaultValue: () => {
          return {
            target: [],
            attr: [],
          };
        },
      }),
      setComponent('row-group'),
      v.title('nodeAttrs'),
      actions.wrappers.patch(['fieldset']),
      actions.class.top('bg-base-200 border-base-300 rounded-box w-xs border p-4'),
    ),
  }),
  setAlias('aclView'),
  actions.providers.patch([AclService]),
);
