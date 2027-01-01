import * as v from 'valibot';
import ms from 'ms';
import { isIpOrCidr } from './net';

/**
 * Value-level rules of the policy language, shared by the form, the graph card guards and the JSON schema.
 * Each rule mirrors a headscale policy-v2 validation rule; the comment names the backend constraint.
 */

// ------------------------------------------------------------------
// Protocol
// ------------------------------------------------------------------

// Protocol-name suggestion list (custom protocol numbers 0-255 go through free input)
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
] as const;

/** headscale validateProtocolPortCompatibility: only tcp/udp/sctp (6/17/132) may carry specific ports */
const PORT_CAPABLE_NAMES = new Set(['tcp', 'udp', 'sctp']);
const PORT_CAPABLE_NUMS = new Set(['6', '17', '132']);

/** empty proto = all TCP/UDP (official docs), also treated as port-capable */
export function isPortCapableProto(proto?: string): boolean {
  if (!proto) return true;
  const p = proto.toLowerCase();
  return PORT_CAPABLE_NAMES.has(p) || PORT_CAPABLE_NUMS.has(p);
}

/** proto gate: protocol name, protocol number 0-255, or '*' */
export function isProtoValue(x: string): boolean {
  return x === '*' || /^\d+$/.test(x) && +x <= 255 || (PROTO_OPTIONS as readonly string[]).includes(x.toLowerCase());
}

// ------------------------------------------------------------------
// Ports
// ------------------------------------------------------------------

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

/** grant ip entry: `*` or `protocol:ports` (proto name/number + a valid port list) */
export function isValidIpPort(x: string): boolean {
  if (x === '*') return true;
  const m = /^([\w-]+):([\d,\-*]+)$/.exec(x);
  return !!m && isProtoValue(m[1]!) && isValidPortList(m[2]!);
}

/**
 * dst may look like "tag:web:80,443" / "host:22" / "*:22" / "[fd7a::1]:22"; split alias and ports.
 * A trailing ":xx" on a bare IPv6 address (e.g. fd7a::1) is part of the address, not a port.
 */
export function splitDst(dst: string): { alias: string; ports?: string } {
  if (/^[0-9a-f:]+$/i.test(dst) && dst.includes(':')) return { alias: dst };
  const m = /^(.*):(\d[\d,\-]*|\*)$/.exec(dst);
  return m ? { alias: m[1]!, ports: m[2] } : { alias: dst };
}

/** Backend hard rule: every acl dst entry must carry ":port"; missing port defaults to * (IPv6 auto-bracketed) */
export function ensureDstPort(dst: string): string {
  const { alias, ports } = splitDst(dst);
  if (ports) return dst;
  return isIpOrCidr(alias) && alias.includes(':') ? `[${alias}]:*` : `${alias}:*`;
}

/** Normalize a group's dst ports to `*` when the protocol does not support ports */
export function stripDstPorts(dst: string[]): string[] {
  return dst.map((d) => {
    const { alias } = splitDst(d);
    return alias === '*' || /^(tag:|group:|autogroup:)/.test(alias) ? `${alias}:*` : alias;
  });
}

export const portListField = (
  msg = $localize`:@@app.validation.port-list:e.g. 80,443 / 8000-8099 (1-65535, ranges ascending); empty = * all ports`,
) => v.pipe(v.string(), v.check(isValidPortList, msg));

export const grantIpField = () =>
  v.pipe(
    v.string(),
    v.check(isValidIpPort, $localize`:@@app.validation.grant-ip:protocol:port, e.g. tcp:80,443 / udp:* / *`),
  );

// ------------------------------------------------------------------
// Names
// ------------------------------------------------------------------

/** headscale ErrTagNameMustStartWithLetter: the name after `tag:` starts with an ASCII letter */
export function isTagName(x: string): boolean {
  return /^[a-zA-Z]/.test(x);
}

/** human-friendly hostname: no '@', no ':' (v6 hosts are not allowed) */
export function isHostName(x: string): boolean {
  return !x.includes('@') && !x.includes(':');
}

/** ssh users entry: user@ / tag: / group: / autogroup:nonroot (v2 removed the "*" wildcard user) */
export function isSshUserValue(x: string): boolean {
  return /^[\w.-]+@$/.test(x) || x.startsWith('tag:') || x.startsWith('group:') || x === 'autogroup:nonroot';
}

/** autoApprover / tagOwner member: user@ / group: / tag: */
export function isApproverValue(x: string): boolean {
  return /^\S+@$/.test(x) || x.startsWith('group:') || x.startsWith('tag:');
}

/**
 * peer capability name (v2 validateCapabilityName): headscale only rejects URL schemes and the
 * tailscale.com domain outside the allowlist, so the practical forms are `x`, `x/y` and
 * `x:y` (drive:share, nextdns:abc123, tailscale.com/cap/drive). Colon must be allowed here:
 * CAP_OPTIONS itself suggests `drive:share`, and rejecting it breaks the grant / nodeAttr pickers.
 */
export function isCapName(x: string): boolean {
  return !/\/\//.test(x) && /^[\w.-]+(?::[\w.-]+)?(?:\/[\w.-]+)*$/.test(x);
}

// ------------------------------------------------------------------
// checkPeriod (ssh, action=check): "always" or a Go duration, 0 < d <= 168h
// ------------------------------------------------------------------

export function isCheckPeriod(x: string): boolean {
  if (!x) return true;
  if (x === 'always') return true;
  const msValue = ms(x as ms.StringValue);
  return Number.isFinite(msValue) && msValue > 0 && msValue <= 168 * 3600 * 1000;
}

export const checkPeriodField = () =>
  v.pipe(
    v.string(),
    v.check(
      isCheckPeriod,
      $localize`:@@app.validation.check-period:Go duration (e.g. 24h, up to 168h), "always", or empty to clear`,
    ),
  );

// ------------------------------------------------------------------
// Autogroup sets (headscale accepts a different set per position)
// ------------------------------------------------------------------

export const AUTOGROUPS = {
  /** acls/grants src: member/tagged/danger-all (validateAutogroupForSrc) */
  src: ['autogroup:member', 'autogroup:tagged', 'autogroup:danger-all'],
  /** acls/grants dst: internet/member/tagged/self (danger-all is rejected as dst) */
  dst: ['autogroup:internet', 'autogroup:member', 'autogroup:tagged', 'autogroup:self'],
  /** ssh src: member/tagged (self is dst-only) */
  sshSrc: ['autogroup:member', 'autogroup:tagged'],
  /** ssh dst: member/tagged/self */
  sshDst: ['autogroup:member', 'autogroup:tagged', 'autogroup:self'],
  /** ssh users: nonroot only */
  sshUsers: ['autogroup:nonroot'],
  /** nodeAttrs target: member/tagged (validateAutogroupForNodeAttrs) */
  nodeAttrs: ['autogroup:member', 'autogroup:tagged'],
} as const;

/** tailscale.com/cap short names the pickers suggest; custom `prefix:name` caps go through free input */
export const CAP_OPTIONS: string[] = [
  'randomize-client-port',
  'disable-relay-server',
  'disable-captive-portal-detection',
  'magicdns-aaaa',
  'nextdns:no-device-info',
  'drive:share',
  'drive:access',
] as const;

/** grant ip suggestions (the value is free-form with isValidIpPort validation) */
export const GRANT_IP_SUGGESTIONS = ['*', 'tcp:22', 'tcp:80,443', 'udp:*', 'icmp'];

export const SSH_ACTIONS = ['accept', 'check'] as const;

/** legacy top-level keys from the v1 policy engine; headscale v0.29 policy v2 rejects them outright */
export const LEGACY_POLICY_KEYS = [
  'routes',
  'exitNode',
  'src_ports',
  'derpMap',
  'derp',
  'dns',
  'paths',
  'roles',
  'oidcIssuers',
] as const;
