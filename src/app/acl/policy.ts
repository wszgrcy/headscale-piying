import { ensureDstPort } from './rules';
import { LEGACY_POLICY_KEYS } from './rules';
import type { AclRule, GrantRule } from './types';

/**
 * The boundary between the UI model and the headscale wire format. The View form, the Graph and the
 * Monaco editor all keep the same in-memory object; only these two functions adapt it to / from the backend.
 */

/**
 * Final transform before submit/check:
 * - acl dst defaults to ":*" (backend hard rule: every dst must carry a port);
 * - half-finished rules with empty src or dst (orphan nodes on the graph) are rejected by the backend / are
 *   meaningless, so they are silently skipped on submit;
 * - the row model's hidden `action` literal is not a grant field, and the single-value `ip` string splits back
 *   into the wire array.
 */
export function normalizeForBackend(policy: Record<string, unknown>): Record<string, unknown> {
  const out = structuredClone(policy ?? {});
  if (Array.isArray(out['acls'])) {
    out['acls'] = (out['acls'] as AclRule[])
      .filter((r) => (r.src?.length ?? 0) > 0 && (r.dst?.length ?? 0) > 0)
      .map((r) => ({ ...r, dst: r.dst.map(ensureDstPort) }));
  }
  if (Array.isArray(out['grants'])) {
    out['grants'] = (out['grants'] as GrantRule[])
      .filter((g) => (g['src'] as string[])?.length && (g['dst'] as string[])?.length)
      .map((g) => {
        const { action: _a, ...rest } = g as GrantRule & { action?: string };
        const ipRaw = (rest as { ip?: string[] | string })['ip'];
        const ip = typeof ipRaw === 'string' ? ipRaw.split(',').filter(Boolean) : ipRaw;
        return { ...rest, ip: ip ?? [] };
      });
  }
  return out;
}

/**
 * Load transform (backend -> view model): the view form's grant `ip` is a single-value editable-select
 * (its control value must be a string), so the wire array is joined on load.
 */
export function transformFromBackend(policy: Record<string, unknown>): Record<string, unknown> {
  const out = structuredClone(policy ?? {});
  if (Array.isArray(out['grants'])) {
    out['grants'] = (out['grants'] as GrantRule[]).map((g) =>
      Array.isArray(g['ip']) ? { ...g, ip: (g['ip'] as string[]).join(',') } : g,
    );
  }
  return out;
}

/** Legacy v1 top-level keys: headscale v0.29 policy v2 rejects them, so warn with a readable hint up front */
export function findLegacyKeys(policy: string): string[] {
  try {
    const obj = JSON.parse(policy) as Record<string, unknown>;
    return LEGACY_POLICY_KEYS.filter((key) => key in obj);
  } catch {
    return [];
  }
}
