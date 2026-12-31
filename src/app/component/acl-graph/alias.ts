import { ipInCidr, isIpOrCidr } from '../../acl/net';
import type { AliasKind, GraphDevice, GraphPolicy } from '../../acl/types';

/**
 * Graph-only alias semantics: turning a policy alias into the device set it matches.
 * Every *definition* (types, IP/CIDR rules, ports, protocols, autogroups, caps) lives in src/app/acl;
 * this file re-exports the pieces the graph nodes use, so imports stay short, and adds the
 * alias → devices resolution the graph is built on.
 */

export * from '../../acl';

/** classify an alias string into the kind of node it renders as */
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
      return devices.filter((d) => d.ips.some((ip) => isIpOrCidr(ip) && ipInCidr(ip, alias))).map((d) => d.name);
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
