import * as v from 'valibot';
import { IPV4_REGEX, IPV6_REGEX } from 'valibot';
import { actions, NFCSchema, setComponent } from '@piying/view-angular-core';
import { SourceOption } from '../source-picker/type';

/**
 * ACL alias resolution (simplified for the graph, pure functions).
 * A production version would need standalone tests against headscale hscontrol/policy/v2 cases.
 */

export interface AclRule {
  action: string;
  src: string[];
  dst: string[];
  proto?: string;
  [k: string]: unknown;
}

export interface GraphPolicy {
  groups?: Record<string, string[]>;
  hosts?: Record<string, string>;
  tagOwners?: Record<string, string[]>;
  acls?: AclRule[];
  grants?: unknown;
  [k: string]: unknown;
}

export interface GraphDevice {
  name: string;
  /** Owner username (without @); null for tagged nodes */
  user: string | null;
  tags: string[];
  ips: string[];
}

export type AliasKind = 'star' | 'autogroup' | 'group' | 'tag' | 'user' | 'host' | 'ip' | 'unknown';

// ------------------------------------------------------------------
// IP/CIDR validation: reuse valibot built-in regexes (IPV4_REGEX/IPV6_REGEX) as much as possible,
// take their source, strip anchors and append an optional CIDR suffix, to avoid hand-writing duplicate IP regexes.
// ------------------------------------------------------------------
const unanchor = (r: RegExp): string => r.source.replace(/^\^/, '').replace(/\$[a-z]*$/, '');
/** /0-32 prefix length */
const V4_PREFIX = '(?:\\/(?:[12]?\d|3[0-2]))?';
/** /0-128 prefix length */
const V6_PREFIX = '(?:\\/(?:1(?:2[0-8]|[01]\d)|[01]?\d))?';

export const IPV4_CIDR_REGEX = new RegExp(`^${unanchor(IPV4_REGEX)}${V4_PREFIX}$`, 'u');
export const IPV6_CIDR_REGEX = new RegExp(`^${unanchor(IPV6_REGEX)}${V6_PREFIX}$`, 'u');
/** IP or CIDR (v4/v6 both ok), shared by alias classification and form validation */
export const IP_CIDR_REGEX = new RegExp(`(?:${unanchor(IPV4_CIDR_REGEX)}|${unanchor(IPV6_CIDR_REGEX)})`, 'u');

/** valibot schema: IP or CIDR string (for dialog forms) */
export const ipCidrField = () => v.pipe(v.string(), v.regex(IP_CIDR_REGEX, 'IPv4/IPv6 address or CIDR required'));

export function isIpOrCidr(s: string): boolean {
  return IP_CIDR_REGEX.test(s);
}

export function classifyAlias(alias: string, policy: GraphPolicy): AliasKind {
  if (alias === '*') return 'star';
  if (alias.startsWith('autogroup:')) return 'autogroup';
  if (alias.startsWith('group:')) return 'group';
  if (alias.startsWith('tag:')) return 'tag';
  if (alias.includes('@')) return 'user';
  if (policy.hosts && alias in policy.hosts) return 'host';
  if (isIpOrCidr(alias)) return 'ip';
  return 'unknown';
}

/**
 * dst may look like "tag:web:80,443" / "host:22" / "*:22" / "[fd7a::1]:22"; split out alias and ports.
 * A trailing ":xx" on a bare IPv6 address (e.g. fd7a::1) is part of the address, not a port.
 */
export function splitDst(dst: string): { alias: string; ports?: string } {
  if (IPV6_REGEX.test(dst)) return { alias: dst };
  const m = /^(.*):(\d[\d,\-]*|\*)$/.exec(dst);
  return m ? { alias: m[1]!, ports: m[2] } : { alias: dst };
}

/** Backend hard rule: every dst entry must carry ":port"; default to * when missing (auto-parenthesize IPv6 addresses) */
export function ensureDstPort(dst: string): string {
  const { alias, ports } = splitDst(dst);
  if (ports) return dst;
  if (IPV6_REGEX.test(alias)) return `[${alias}]:*`;
  return `${alias}:*`;
}

/** Port list: empty / * / comma-separated single ports or ranges (1-65535, ranges ascending) */
export function isValidPortList(x: string): boolean {
  if (x === '' || x === '*') return true;
  for (const part of x.split(',')) {
    const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(part);
    if (!m) return false;
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (a < 1 || b < 1 || a > 65535 || b > 65535 || b < a) return false;
  }
  return true;
}

function v4ToInt(s: string): number {
  return s.split('.').reduce((acc, o) => acc * 256 + (Number(o) || 0), 0);
}

/** Expand IPv6 into 8 groups of 4 hex bytes (zero-filling ::); returns null when it embeds v4 / is invalid */
function v6Groups(ip: string): string[] | null {
  if (!IPV6_REGEX.test(ip) || ip.includes('.')) return null;
  const parts: string[] = [];
  const dbl = ip.split('::');
  if (dbl.length > 2) return null;
  if (dbl.length === 2) {
    const head = dbl[0] ? dbl[0]!.split(':') : [];
    const tail = dbl[1] ? dbl[1]!.split(':') : [];
    parts.push(...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail);
  } else {
    parts.push(...ip.split(':'));
  }
  if (parts.length !== 8) return null;
  return parts.map((p) => p.padStart(4, '0'));
}

function v6ToBig(ip: string): bigint | null {
  const g = v6Groups(ip);
  if (!g) return null;
  return g.reduce((acc, p) => (acc << 16n) | BigInt(`0x${p}`), 0n);
}

export function ipInCidr(ip: string, cidr: string): boolean {
  const [base = '', bitsStr] = cidr.split('/');
  if (IPV6_REGEX.test(base) || IPV6_REGEX.test(ip)) {
    const a = v6ToBig(ip);
    const b = v6ToBig(base);
    if (a === null || b === null) return false;
    const bits = bitsStr ? Number(bitsStr) : 128;
    if (bits === 0) return true;
    const mask = (BigInt('0xffffffffffffffff') << BigInt(128 - bits) & BigInt('0xffffffffffffffff'));
     
    return (a & mask) === (b & mask);
  }
  const bits = bitsStr ? Number(bitsStr) : 32;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
   
  return (v4ToInt(ip) & mask) === (v4ToInt(base) & mask);
}

/**
 * Expand an alias into a device-name list. A host with no matching device returns the virtual node `host:name (ip)`;
 * autogroup:internet returns `(internet)`; unsupported/unmatched aliases return an empty array.
 */
export function resolveAlias(alias: string, policy: GraphPolicy, devices: GraphDevice[]): string[] {
  const kind = classifyAlias(alias, policy);
  switch (kind) {
    case 'star':
      return devices.map((d) => d.name);
    case 'autogroup':
      if (alias === 'autogroup:internet') return ['(internet)'];
      if (alias === 'autogroup:member')
        return devices.filter((d) => !d.tags.length && d.user).map((d) => d.name);
      if (alias === 'autogroup:tagged')
        return devices.filter((d) => d.tags.length).map((d) => d.name);
      if (alias === 'autogroup:danger-all') return devices.map((d) => d.name);
      // self / shared / partner etc. are not expanded for now
      return [];
    case 'group': {
      const members = policy.groups?.[alias] ?? [];
      return devices
        .filter((d) => d.user && members.some((m) => m.replace(/@$/, '') === d.user))
        .map((d) => d.name);
    }
    case 'tag':
      return devices.filter((d) => d.tags.includes(alias)).map((d) => d.name);
    case 'user': {
      const name = alias.replace(/@$/, '');
      return devices.filter((d) => d.user === name).map((d) => d.name);
    }
    case 'host': {
      const ip = policy.hosts![alias]!;
      const hit = devices.filter((d) => d.ips.includes(ip)).map((d) => d.name);
      return hit.length ? hit : [`host:${alias} (${ip})`];
    }
    case 'ip':
      return devices.filter((d) => d.ips.some((ip) => ipInCidr(ip, alias))).map((d) => d.name);
    default:
      return [];
  }
}

/** Edge-label chip short name: autogroup:member -> member, tag:web -> web, 100.64.0.0/24 -> net */
export function shortAlias(alias: string): string {
  const stripped = alias.replace(/^(autogroup|group|tag):/, '').replace(/@$/, '');
  if (stripped !== alias) return stripped || alias;
  if (isIpOrCidr(alias)) return alias.split('/')[0]!.split('.').slice(-2).join('.');
  return alias;
}

export const KIND_LABEL: Record<AliasKind, string> = {
  star: 'ANY',
  autogroup: 'AG',
  group: 'GRP',
  tag: 'TAG',
  user: 'USER',
  host: 'HOST',
  ip: 'IP',
  unknown: '?',
};

export const KIND_CLASS: Record<AliasKind, string> = {
  star: 'border-warning bg-warning/10',
  autogroup: 'border-warning/60 bg-warning/10',
  group: 'border-secondary bg-secondary/10',
  tag: 'border-accent bg-accent/10',
  user: 'border-primary bg-primary/10',
  host: 'border-info bg-info/10',
  ip: 'border-base-content/40 bg-base-content/5',
  unknown: 'border-error bg-error/10',
};

// ------------------------------------------------------------------
// Rule-edit dialog schemas (picker-ref / source-picker / editable-badge / editable-select)
// ------------------------------------------------------------------

// Port capability (not persisted, derived from proto): in headscale only tcp/udp/sctp (numbers 6/17/132) may specify ports;
// empty proto = all TCP/UDP (official docs), also treated as port-capable
const PORT_CAPABLE_NAMES = new Set(['tcp', 'udp', 'sctp']);
const PORT_CAPABLE_NUMS = new Set(['6', '17', '132']);

export function isPortCapableProto(proto?: string): boolean {
  if (!proto) return true;
  const p = proto.toLowerCase();
  return PORT_CAPABLE_NAMES.has(p) || PORT_CAPABLE_NUMS.has(p);
}

// Protocol-name suggestion list (custom protocol numbers go through overlay-select free input)
export const PROTO_OPTIONS = [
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
];

export function createSourceListDefine(options: SourceOption[], usePort?: boolean) {
  return v.pipe(
    v.string(),
    setComponent('picker-ref'),
    actions.inputs.patch({ changeClose: true }),
    actions.inputs.patch({
      trigger: v.pipe(
        NFCSchema,
        setComponent('button'),
        actions.inputs.patch({ color: 'primary', shape: 'circle', size: 'xs' }),
        actions.inputs.patchAsync({
          content: () => ({ icon: { fontIcon: 'add' } }),
        }),
        // The button's transform offset causes a scrollbar
        actions.wrappers.patch([{ type: 'div', attributes: { class: 'overflow-hidden' } }]),
      ),
      content: v.pipe(
        v.any(),
        setComponent('source-picker'),
        actions.inputs.patch({ usePort: usePort }),
        actions.inputs.patchAsync({ options: () => options }),
      ),
    }),
  );
}

export interface PickerSources {
  users: string[];
  groups: string[];
  tags: string[];
  hosts: [string, string][];
  cidrs: string[];
}

export function buildSourceOptions(s: PickerSources): SourceOption[] {
  return [
    { label: 'User', children: s.users.map((u) => ({ label: `${u}@`, value: `${u}@` })) },
    { label: 'Group', children: s.groups.map((g) => ({ label: g, value: g })) },
    { label: 'Tag', children: s.tags.map((t) => ({ label: t, value: t })) },
    {
      label: 'Host',
      children: s.hosts.map(([h, ip]) => ({ label: `${h} (${ip})`, value: h })),
    },
    {
      label: 'Autogroup',
      children: ['member', 'tagged', 'internet', 'danger-all'].map((a) => ({
        label: `autogroup:${a}`,
        value: `autogroup:${a}`,
      })),
    },
    {
      label: 'Ip/Cidr',
      children: s.cidrs.map((c) => ({ label: c, value: c })),
      define: ipCidrField(),
    },
    { label: 'ANY', children: [{ label: '*', value: '*' }] },
  ];
}

/** Rule-edit dialog: src/dst are managed by graph edges; the dialog only edits mutable attributes (proto) */
