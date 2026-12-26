import { expect, it, vi } from 'vitest';
import { staffStepUpScope, sameStaffStepUpScope } from './staff-step-up-scope';
import { getAccessToken } from './session';
vi.mock('./session', () => ({ getAccessToken: vi.fn() }));
const user = '00000000-0000-4000-8000-000000000001';
const sid = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const token = (sub: string, sessionId: string, nonce: string) =>
  `synthetic.${Buffer.from(JSON.stringify({ sub, sid: sessionId, nonce })).toString('base64url')}.fixture`;
it('same synthetic session refresh yields stable nonsecret marker, not access token or session ID', async () => {
  const first = token(user, sid, 'before');
  const second = token(user, sid, 'after');
  const scope = staffStepUpScope(first, user);
  expect(scope).toEqual(staffStepUpScope(second, user));
  expect(JSON.stringify(scope)).not.toContain(first);
  expect(JSON.stringify(scope)).not.toContain(sid);
  vi.mocked(getAccessToken).mockResolvedValueOnce(second);
  expect(await sameStaffStepUpScope(scope)).toBe(true);
});
it('different session or owner cannot match stale view', async () => {
  const scope = staffStepUpScope(token(user, sid, 'before'), user);
  expect(staffStepUpScope(token(other, sid, 'before'), user)).toBeNull();
  vi.mocked(getAccessToken).mockResolvedValueOnce(token(user, other, 'changed'));
  expect(await sameStaffStepUpScope(scope)).toBe(false);
  vi.mocked(getAccessToken).mockResolvedValueOnce(undefined);
  expect(await sameStaffStepUpScope(scope)).toBe(false);
});
