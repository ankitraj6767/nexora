import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { cookies } from 'next/headers';
import { acceptInvitation } from './actions';
import { INVITATION_COOKIE, INVITATION_PATH } from '@/lib/invitation';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/session', () => ({ clearSession: vi.fn() }));
const token = 'synthetic-disposable-invitation-placeholder';
const id = '00000000-0000-4000-8000-000000000001';
const approval = '00000000-0000-4000-8000-000000000002';
const remove = vi.fn(),
  get = vi.fn();
const grant = { invitationId: id, role: 'MODERATOR', outcome: 'GRANTED' };
const pending = {
  invitationId: id,
  role: 'ADMIN',
  outcome: 'APPROVAL_PENDING',
  approvalId: approval,
};
beforeEach(() => {
  vi.resetAllMocks();
  get.mockReturnValue({ value: token });
  vi.mocked(cookies).mockResolvedValue({ get, delete: remove } as unknown as Awaited<
    ReturnType<typeof cookies>
  >);
});
const accept = () => acceptInvitation({}, new FormData());
it('valid native personal acceptance exact granted clears opaque server token only after receipt', async () => {
  vi.mocked(api).mockResolvedValue(grant);
  const result = await accept();
  expect(result.accepted).toEqual(grant);
  expect(result.success).toContain('now holds');
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/staff/invitations/accept', {
    method: 'POST',
    expectedStatus: 200,
    noRetry: true,
    body: { token },
  });
  expect(remove).toHaveBeenCalledExactlyOnceWith({
    name: INVITATION_COOKIE,
    path: INVITATION_PATH,
  });
  expect(JSON.stringify(result)).not.toContain(token);
});
it.each([pending, { ...pending, role: 'TRUST_SAFETY_ADMIN' }])(
  'valid severe approval pending never falsely grants before second approval',
  async (raw) => {
    vi.mocked(api).mockResolvedValue(raw);
    const result = await accept();
    expect(result.accepted).toEqual(raw);
    expect(result.success).toContain('needs a second administrator');
    expect(result.success).not.toContain('now holds');
    expect(remove).toHaveBeenCalledOnce();
  },
);
it.each([
  null,
  { ...grant, invitationId: 'bad' },
  { ...grant, role: 'SUPER_ADMIN' },
  { ...grant, role: 'BUSINESS' },
  { ...grant, role: 'ADMIN' },
  { ...pending, role: 'SUPPORT' },
  { ...pending, approvalId: null },
  { ...grant, approvalId: approval },
  { ...grant, outcome: 'UNKNOWN' },
  { ...grant, token },
])(
  'malformed/contradictory or unexpected native receipt never claims grant or consumes cookie %j',
  async (raw) => {
    vi.mocked(api).mockResolvedValue(raw);
    const result = await accept();
    expect(result.actionUnconfirmed).toBe(true);
    expect(result.accepted).toBeUndefined();
    expect(result.success).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain(token);
    expect(remove).not.toHaveBeenCalled();
    expect(api).toHaveBeenCalledOnce();
  },
);
it('native unavailable invitation does not leak existence or consume link', async () => {
  vi.mocked(api).mockRejectedValue(
    new ApiError(404, { error: { code: 'NOT_FOUND', message: 'Not found' } }, ''),
  );
  const result = await accept();
  expect(result.unusable).toBe(true);
  expect(result.error).toContain("can't be accepted by this account");
  expect(remove).not.toHaveBeenCalled();
});
it('native required factor preserves link and reports genuine policy only', async () => {
  vi.mocked(api).mockRejectedValue(
    new ApiError(403, { error: { code: 'MFA_REQUIRED', message: 'Factor required' } }, ''),
  );
  const result = await accept();
  expect(result.needsFactor).toBe(true);
  expect(result.success).toBeUndefined();
  expect(remove).not.toHaveBeenCalled();
});
it('transport uncertainty preserves opaque cookie with no duplicate acceptance', async () => {
  vi.mocked(api).mockRejectedValue(new Error(token));
  const result = await accept();
  expect(result.actionUnconfirmed).toBe(true);
  expect(JSON.stringify(result)).not.toContain(token);
  expect(remove).not.toHaveBeenCalled();
  expect(api).toHaveBeenCalledOnce();
});
it('missing cookie sends no acceptance', async () => {
  get.mockReturnValue(undefined);
  expect((await accept()).unusable).toBe(true);
  expect(api).not.toHaveBeenCalled();
});

it('even an unexpected native refusal message is never allowed to return the opaque cookie', async () => {
  vi.mocked(api).mockRejectedValue(
    new ApiError(409, { error: { code: 'CONFLICT', message: token, requestId: token } }, ''),
  );
  const result = await accept();
  expect(JSON.stringify(result)).not.toContain(token);
  expect(result.actionUnconfirmed).toBe(true);
  expect(remove).not.toHaveBeenCalled();
});
