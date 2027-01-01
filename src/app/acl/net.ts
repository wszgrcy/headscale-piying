import * as v from 'valibot';
import { IPV4_REGEX, IPV6_REGEX } from 'valibot';

/**
 * IP / CIDR primitives shared by form validation, graph alias classification and the Monaco JSON schema.
 * Valibot's built-in IPV4_REGEX/IPV6_REGEX sources are reused (anchors stripped, CIDR suffix appended)
 * instead of hand-writing a duplicate IP regex.
 */
const unanchor = (r: RegExp): string => r.source.replace(/^\^/, '').replace(/\$[a-z]*$/, '');
/** /0-32 prefix length */
const V4_PREFIX = '(?:\\/(?:[12]?\d|3[0-2]))?';
/** /0-128 prefix length */
const V6_PREFIX = '(?:\\/(?:1(?:2[0-8]|[01]\d)|[01]?\d))?';

export const IPV4_CIDR_REGEX = new RegExp(`^${unanchor(IPV4_REGEX)}${V4_PREFIX}$`, 'u');
export const IPV6_CIDR_REGEX = new RegExp(`^${unanchor(IPV6_REGEX)}${V6_PREFIX}$`, 'u');
/** IP or CIDR (v4/v6 both ok) */
export const IP_CIDR_REGEX = new RegExp(`(?:${unanchor(IPV4_CIDR_REGEX)}|${unanchor(IPV6_CIDR_REGEX)})`, 'u');

export function isIpOrCidr(s: string): boolean {
  return IP_CIDR_REGEX.test(s);
}

/** valibot schema: IP or CIDR string (dialog fields / host values) */
export const ipCidrField = () =>
  v.pipe(v.string(), v.regex(IP_CIDR_REGEX, $localize`:@@app.validation.ip-cidr-required:IPv4/IPv6 address or CIDR required`));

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

/** containment test used by alias expansion over device addresses */
export function ipInCidr(ip: string, cidr: string): boolean {
  const [base = '', bitsStr] = cidr.split('/');
  if (IPV6_REGEX.test(base) || IPV6_REGEX.test(ip)) {
    const a = v6ToBig(ip);
    const b = v6ToBig(base);
    if (a === null || b === null) return false;
    const bits = bitsStr ? Number(bitsStr) : 128;
    if (bits === 0) return true;
    const mask = BigInt('0xffffffffffffffff') << BigInt(128 - bits) & BigInt('0xffffffffffffffff');
    return (a & mask) === (b & mask);
  }
  const bits = bitsStr ? Number(bitsStr) : 32;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (v4ToInt(ip) & mask) === (v4ToInt(base) & mask);
}
