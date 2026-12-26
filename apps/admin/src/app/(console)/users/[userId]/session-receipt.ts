import type { AdminSession } from '@/lib/types';
import { isUuid } from '@/lib/validate';

function instant(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}
export function endedCount(value: unknown): number | null {
  if (!value || typeof value !== 'object') return null;
  const count = (value as { sessionsEnded?: unknown }).sessionsEnded;
  return typeof count === 'number' && Number.isInteger(count) && count >= 0 && count <= 2147483647
    ? count
    : null;
}
function sessionView(raw: unknown): AdminSession | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as AdminSession;
  if (
    !isUuid(s.sessionId) ||
    !instant(s.createdAt) ||
    !instant(s.lastSeenAt) ||
    !Array.isArray(s.authMethods) ||
    s.authMethods.some((method) => typeof method !== 'string') ||
    [s.platform, s.appVersion, s.approximateCity].some(
      (value) => value != null && typeof value !== 'string',
    )
  )
    return null;
  return {
    sessionId: s.sessionId,
    createdAt: s.createdAt,
    lastSeenAt: s.lastSeenAt,
    authMethods: [...s.authMethods],
    platform: s.platform ?? undefined,
    appVersion: s.appVersion ?? undefined,
    approximateCity: s.approximateCity ?? undefined,
  };
}
export function liveSessions(raw: unknown, userId: string): AdminSession[] | null {
  if (!raw || typeof raw !== 'object') return null;
  const detail = raw as { account?: { userId?: string }; sessions?: unknown };
  if (detail.account?.userId !== userId || !Array.isArray(detail.sessions)) return null;
  const result: AdminSession[] = [];
  const seen = new Set<string>();
  for (const item of detail.sessions) {
    const session = sessionView(item);
    if (!session || seen.has(session.sessionId)) return null;
    seen.add(session.sessionId);
    result.push(session);
  }
  return result;
}
