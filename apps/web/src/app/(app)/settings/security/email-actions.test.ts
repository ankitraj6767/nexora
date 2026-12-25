import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ api: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: mocks.api,
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));

import { ApiError } from '@/lib/api';
import { requestEmailChange, confirmEmailChange } from './email-actions';
import { readEmailRequest, readEmailCompletion, singleEmailAttempt } from './email-receipts';

const user = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const other = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const changeId = '0195cbb9-ec7a-7501-b234-2ed90fd4c212';
const target = 'synthetic@example.test';
const code = '123456';
const own = { isSelf: true, userId: user };
const requested = {
  changeId,
  validFor: 'PT10M',
  notice: 'If that address is available, a code is on its way.',
};
const exact = { expectedStatus: 200, noRetry: true, rejectRedirect: true };

beforeEach(() => vi.resetAllMocks());

describe('email request and confirmation receipts', () => {
  it('keeps the uniform notice and change id from an exact owner-bound request', async () => {
    mocks.api.mockResolvedValueOnce(own).mockResolvedValueOnce(requested);
    expect(await requestEmailChange(user, target)).toEqual({
      ok: true,
      changeId,
      notice: requested.notice,
    });
    expect(mocks.api.mock.calls).toEqual([
      ['/api/v1/users/me', { ...exact, boundedJsonBytes: 65536 }],
      ['/api/v1/auth/contact/email', { ...exact, method: 'POST', body: { newEmail: target } }],
    ]);
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { ...requested, changeId: 'bad' },
    { ...requested, validFor: 'PT0S' },
    { ...requested, validFor: 600 },
    { ...requested, notice: '' },
  ])('treats malformed request receipt as unconfirmed without dispatching again', async (bad) => {
    mocks.api.mockResolvedValueOnce(own).mockResolvedValueOnce(bad);
    expect(await requestEmailChange(user, target)).toEqual({
      ok: false,
      code: 'EMAIL_REQUEST_UNCONFIRMED',
    });
    expect(mocks.api).toHaveBeenCalledTimes(2);
  });

  it('refuses foreign or malformed own identity before sending a code or confirmation', async () => {
    for (const profile of [
      { isSelf: true, userId: other },
      { isSelf: false, userId: user },
      undefined,
    ]) {
      mocks.api.mockReset().mockResolvedValueOnce(profile);
      expect(await requestEmailChange(user, target)).toEqual({
        ok: false,
        code: 'EMAIL_OWNER_STALE',
      });
      expect(mocks.api).toHaveBeenCalledTimes(1);
      mocks.api.mockReset().mockResolvedValueOnce(profile);
      expect(await confirmEmailChange(user, changeId, target, code)).toEqual({
        ok: false,
        code: 'EMAIL_OWNER_STALE',
      });
      expect(mocks.api).toHaveBeenCalledTimes(1);
    }
    mocks.api.mockReset();
    expect(await confirmEmailChange(user, '../bad', target, code)).toEqual({
      ok: false,
      code: 'EMAIL_INVALID_INPUT',
    });
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it('acknowledges a genuine zero session count only after the exact confirmation', async () => {
    mocks.api.mockResolvedValueOnce(own).mockResolvedValueOnce({ otherSessionsEnded: 0 });
    expect(await confirmEmailChange(user, changeId, target, code)).toEqual({
      ok: true,
      otherSessionsEnded: 0,
    });
    expect(mocks.api.mock.calls).toEqual([
      ['/api/v1/users/me', { ...exact, boundedJsonBytes: 65536 }],
      [
        `/api/v1/auth/contact/email/${changeId}/confirm`,
        { ...exact, method: 'POST', body: { newEmail: target, code } },
      ],
    ]);
    expect(mocks.revalidate).toHaveBeenCalledWith('/settings/security');
    expect(mocks.revalidate).toHaveBeenCalledWith('/settings/account');
  });

  it.each([
    undefined,
    {},
    { otherSessionsEnded: -1 },
    { otherSessionsEnded: '0' },
    { otherSessionsEnded: 0.5 },
  ])('does not invent a completed email change or session count', async (bad) => {
    mocks.api.mockResolvedValueOnce(own).mockResolvedValueOnce(bad);
    expect(await confirmEmailChange(user, changeId, target, code)).toEqual({
      ok: false,
      code: 'EMAIL_CONFIRM_UNCONFIRMED',
    });
    expect(mocks.api).toHaveBeenCalledTimes(2);
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });

  it('preserves the explicit 403 step-up gate, not ambiguous failures', async () => {
    const error = (status: number) =>
      new ApiError(
        status,
        { error: { code: 'STEP_UP_REQUIRED', message: 'Confirm identity.' } },
        '',
      );
    mocks.api.mockResolvedValueOnce(own).mockRejectedValueOnce(error(403));
    expect(await confirmEmailChange(user, changeId, target, code)).toMatchObject({
      ok: false,
      code: 'STEP_UP_REQUIRED',
    });
    mocks.api.mockReset().mockResolvedValueOnce(own).mockRejectedValueOnce(error(503));
    expect(await confirmEmailChange(user, changeId, target, code)).toEqual({
      ok: false,
      code: 'EMAIL_CONFIRM_UNCONFIRMED',
    });
    mocks.api.mockReset().mockRejectedValueOnce(error(403));
    expect(await confirmEmailChange(user, changeId, target, code)).toEqual({
      ok: false,
      code: 'EMAIL_OWNER_STALE',
    });
    expect(mocks.api).toHaveBeenCalledTimes(1);
  });
});

describe('single guarded email dispatch', () => {
  it('coalesces duplicate initial and post-step-up calls; only explicit refusal permits another dispatch', async () => {
    const action = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, code: 'STEP_UP_REQUIRED' })
      .mockResolvedValueOnce({ ok: true, otherSessionsEnded: 2 });
    const run = singleEmailAttempt(action, () => true, { ok: false, code: 'EMAIL_OWNER_STALE' });
    const initial = run();
    expect(run()).toBe(initial);
    expect(await initial).toMatchObject({ code: 'STEP_UP_REQUIRED' });
    const retry = run();
    expect(run()).toBe(retry);
    expect(await retry).toMatchObject({ ok: true, otherSessionsEnded: 2 });
    expect(await run()).toMatchObject({ ok: true });
    expect(action).toHaveBeenCalledTimes(2);
  });

  it('never replays an uncertain action or dispatches after the panel is retired', async () => {
    let current = true;
    const action = vi.fn().mockResolvedValueOnce({ ok: false, code: 'EMAIL_CONFIRM_UNCONFIRMED' });
    const run = singleEmailAttempt(action, () => current, { ok: false, code: 'EMAIL_OWNER_STALE' });
    expect(await run()).toMatchObject({ code: 'EMAIL_CONFIRM_UNCONFIRMED' });
    expect(await run()).toMatchObject({ code: 'EMAIL_CONFIRM_UNCONFIRMED' });
    current = false;
    expect(await run()).toMatchObject({ code: 'EMAIL_OWNER_STALE' });
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('retains valid wire duration and session counts without accepting bogus values', () => {
    expect(readEmailRequest({ ...requested, validFor: 'PT1M30.5S' })).not.toBeNull();
    expect(readEmailRequest({ ...requested, validFor: 'PT99H' })).toBeNull();
    expect(readEmailCompletion({ otherSessionsEnded: 3 })).toEqual({ otherSessionsEnded: 3 });
  });
});
