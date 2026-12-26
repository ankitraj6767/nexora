import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { inviteStaff } from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const actor = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000002',
  other = '00000000-0000-4000-8000-000000000003';
const email = 'Synthetic.Invitee@Example.Invalid',
  hint = 's•••@example.invalid',
  reason = 'Synthetic staff invitation receipt only';
const path = '/api/v1/admin/staff/invitations';
const entry = {
  id,
  emailHint: hint,
  invitedBy: actor,
  role: 'SUPPORT',
  justification: reason,
  status: 'PENDING',
  createdAt: '2026-12-25T12:00:00Z',
  expiresAt: '2027-01-01T12:00:00Z',
};
beforeEach(() => vi.resetAllMocks());
it('exact native 200 receipt validates masked address, role, actor, justification and seven-day link expiry', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor })
    .mockResolvedValueOnce({
      ...entry,
      token: 'never-return-token',
      email: 'never-return@example.invalid',
    });
  const result = await inviteStaff(email, 'SUPPORT', '', ` ${reason} `);
  expect(result.invitation).toEqual({ ...entry, grantExpiresAt: undefined });
  expect(result.success).toContain(hint);
  expect(JSON.stringify(result)).not.toContain('never-return');
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
    method: 'GET',
    cache: 'no-store',
    expectedStatus: 200,
  });
  expect(api).toHaveBeenNthCalledWith(2, path, {
    method: 'POST',
    expectedStatus: 200,
    body: { email, role: 'SUPPORT', justification: reason },
    justification: reason,
  });
});
it.each([
  { ...entry, id: 'bad' },
  { ...entry, emailHint: 'x•••@example.invalid' },
  { ...entry, emailHint: email },
  { ...entry, invitedBy: other },
  { ...entry, role: 'ADMIN' },
  { ...entry, justification: 'wrong' },
  { ...entry, status: 'ACCEPTED' },
  { ...entry, createdAt: 'invalid' },
  { ...entry, expiresAt: '2027-01-02T12:00:00Z' },
  { ...entry, grantExpiresAt: '2027-01-01T12:00:00Z' },
  { ...entry, acceptedUserId: other },
  { ...entry, approvalId: other },
  { ...entry, revokedAt: entry.createdAt },
  null,
])('wrong invitation receipt is ambiguous, never success or resend %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce({ userId: actor }).mockResolvedValueOnce(raw);
  const r = await inviteStaff(email, 'SUPPORT', '', reason);
  expect(r.actionUnconfirmed).toBe(true);
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
});
it('role expiry is separate from invitation TTL and checked exactly', async () => {
  const expiresOn = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const expiry = `${expiresOn}T23:59:59.000Z`;
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor })
    .mockResolvedValueOnce({ ...entry, grantExpiresAt: expiry });
  expect((await inviteStaff(email, 'SUPPORT', expiresOn, reason)).invitation?.grantExpiresAt).toBe(
    expiry,
  );
  expect(api).toHaveBeenNthCalledWith(2, path, {
    method: 'POST',
    expectedStatus: 200,
    body: { email, role: 'SUPPORT', justification: reason, expiresAt: expiry },
    justification: reason,
  });
  vi.mocked(api).mockResolvedValueOnce({ userId: actor }).mockResolvedValueOnce(entry);
  expect((await inviteStaff(email, 'SUPPORT', expiresOn, reason)).actionUnconfirmed).toBe(true);
});
it.each([
  { status: 403, code: 'STEP_UP_REQUIRED', key: 'needsStepUp' },
  { status: 403, code: 'MFA_REQUIRED', key: 'needsPasskey' },
  { status: 403, code: 'FORBIDDEN', key: 'error' },
] as const)('preserves native $code and never adds a retry', async ({ status, code, key }) => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor })
    .mockRejectedValueOnce(
      new ApiError(status, { error: { code, message: 'Synthetic refusal' } }, 'fixture'),
    );
  const r = await inviteStaff(email, 'SUPPORT', '', reason);
  expect(r[key]).toBeTruthy();
  expect(r.actionUnconfirmed).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  new Error('transport'),
  new ApiError(503, { error: { code: 'FORBIDDEN', message: 'Synthetic failure' } }, 'fixture'),
  new ApiError(409, { error: { code: 'CONFLICT', message: 'Check existing invite' } }, 'fixture'),
])('lost or conflicted receipt requires current invitations review %j', async (error) => {
  vi.mocked(api).mockResolvedValueOnce({ userId: actor }).mockRejectedValueOnce(error);
  const r = await inviteStaff(email, 'SUPPORT', '', reason);
  expect(r.actionUnconfirmed).toBe(true);
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
});
it('missing actor prevents any email-send request', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: 'invalid' });
  expect((await inviteStaff(email, 'SUPPORT', '', reason)).error).toContain(
    'No invitation was sent',
  );
  expect(api).toHaveBeenCalledTimes(1);
});

it('higher staff invitation confirmation never implies immediate role grant; independent approval remains required', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor })
    .mockResolvedValueOnce({ ...entry, role: 'ADMIN' });
  const r = await inviteStaff(email, 'ADMIN', '', reason);
  expect(r.success).toContain('required independent approval');
  expect(r.invitation?.status).toBe('PENDING');
});
