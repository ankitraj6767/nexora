import { emailUuid } from '../email-receipts';
export interface SessionView {
  sessionId: string;
  platform?: string | null;
  appVersion?: string | null;
  approximateCity?: string | null;
  createdAt: string;
  lastSeenAt?: string | null;
  current: boolean;
  authMethods: string[];
}
export interface SigninView {
  at: string;
  outcome: string;
  platform?: string | null;
  approximateCity?: string | null;
  newDevice: boolean;
  currentSession: boolean;
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function timestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}
function text(value: unknown): boolean {
  return value === null || value === undefined || typeof value === 'string';
}
export function readSessionViews(value: unknown): SessionView[] | null {
  if (!Array.isArray(value)) return null;
  const rows: unknown[] = value;
  const seen = new Set<string>();
  for (const row of rows) {
    if (
      !record(row) ||
      typeof row.sessionId !== 'string' ||
      !emailUuid.test(row.sessionId) ||
      seen.has(row.sessionId) ||
      !timestamp(row.createdAt) ||
      (row.lastSeenAt != null && !timestamp(row.lastSeenAt)) ||
      !text(row.platform) ||
      !text(row.appVersion) ||
      !text(row.approximateCity) ||
      typeof row.current !== 'boolean' ||
      !Array.isArray(row.authMethods) ||
      !row.authMethods.every((method: unknown) => typeof method === 'string')
    )
      return null;
    seen.add(row.sessionId);
  }
  const list = rows as SessionView[];
  return list.filter((row) => row.current).length === 1 ? list : null;
}
export function readSigninViews(value: unknown): SigninView[] | null {
  if (!Array.isArray(value)) return null;
  const rows: unknown[] = value;
  return rows.every(
    (row) =>
      record(row) &&
      timestamp(row.at) &&
      typeof row.outcome === 'string' &&
      text(row.platform) &&
      text(row.approximateCity) &&
      typeof row.newDevice === 'boolean' &&
      typeof row.currentSession === 'boolean',
  )
    ? (rows as SigninView[])
    : null;
}
