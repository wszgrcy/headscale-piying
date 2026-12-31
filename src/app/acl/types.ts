/**
 * Single source of truth for the tailnet policy (headscale policy v2) shape.
 * The View form, the Graph canvas, the Monaco editor schema and the submit/check
 * normalization all read these types — there is no per-tab copy of the policy shape.
 */

export interface AclRule {
  action: string;
  src: string[];
  /** acl dst entries carry ports: `tag:web:80,443` */
  dst: string[];
  proto?: string;
  [k: string]: unknown;
}

export interface GrantRule {
  src: string[];
  dst: string[];
  /** headscale ProtocolPort wire form, e.g. "tcp:80,443" / "*" */
  ip?: string[];
  /** peer capabilities: cap name -> values (headscale PeerCapMap) */
  app?: Record<string, unknown[]>;
  /** relay targets: tags only (headscale ErrGrantViaNotATag) */
  via?: string[];
}

export interface SshRule {
  action: string;
  src: string[];
  dst: string[];
  users: string[];
  /** "always" or a Go duration <= 168h, only legal with action=check */
  checkPeriod?: string;
}

export interface NodeAttrRule {
  target: string[];
  attr?: string[];
  ipPool?: string[];
}

export interface AutoApprovers {
  /** cidr -> approver aliases */
  routes?: Record<string, string[]>;
  exitNode?: string[];
}

export interface GraphPolicy {
  groups?: Record<string, string[]>;
  hosts?: Record<string, string>;
  tagOwners?: Record<string, string[]>;
  acls?: AclRule[];
  grants?: GrantRule[];
  ssh?: SshRule[];
  nodeAttrs?: NodeAttrRule[];
  autoApprovers?: AutoApprovers;
  /** top-level switch: randomize the WireGuard source port on every node */
  randomizeClientPort?: boolean;
  /** Policy test sections: the graph does not visualize them, they pass through untouched */
  tests?: unknown[];
  sshTests?: unknown[];
}

/** Sections the graph renders as rule nodes; aa (autoApprovers) keys are cidr / 'exitNode' */
export type Sec = 'acl' | 'ssh' | 'grant' | 'nodeattr' | 'aa';

/** node id prefix per section (`rule:3`, `ssh:0`, `gr:1`, `na:2`, `aa:10.0.0.0/24`) */
export const SEC_PREFIX: Record<Sec, string> = {
  acl: 'rule',
  ssh: 'ssh',
  grant: 'gr',
  nodeattr: 'na',
  aa: 'aa',
};

/** Section key in the policy JSON (`acl` -> `acls`), used by every writer */
export const SEC_KEY: Record<Sec, keyof GraphPolicy & string> = {
  acl: 'acls',
  ssh: 'ssh',
  grant: 'grants',
  nodeattr: 'nodeAttrs',
  aa: 'autoApprovers',
};

/** Alias card definition sections (alias -> definition key in the policy JSON) */
export const ALIAS_KEY: Record<'host' | 'group' | 'tag', keyof GraphPolicy & string> = {
  host: 'hosts',
  group: 'groups',
  tag: 'tagOwners',
};

export function ruleId(sec: Sec, key: string): string {
  return `${SEC_PREFIX[sec]}:${key}`;
}

export function parseRuleId(id: string): { sec: Sec; key: string } | null {
  const entry = Object.entries(SEC_PREFIX).find(([, p]) => id.startsWith(`${p}:`));
  return entry ? { sec: entry[0] as Sec, key: id.slice(entry[1]!.length + 1) } : null;
}

export interface GraphDevice {
  name: string;
  /** Owner username (without @); null for tagged nodes */
  user: string | null;
  tags: string[];
  ips: string[];
  /** Subnet routes the device advertises (router band) */
  routes: string[];
  online: boolean;
}

export type AliasKind = 'star' | 'autogroup' | 'group' | 'tag' | 'user' | 'host' | 'ip' | 'unknown';
