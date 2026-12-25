import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ api: vi.fn(), token: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: mocks.api,
}));
vi.mock('@/lib/session', () => ({ getAccessToken: mocks.token }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
import { updatePrivacySettings } from '../settings-actions';
import { passkeyBinding } from '../security/passkey-session';
import { readPrivacyCatalogue } from './privacy-catalogue';
const user = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const sid = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const other = '0195cbb9-ec7a-7501-b234-2ed90fd4c212';
const token = (session = sid) =>
  'fixture.' +
  Buffer.from(JSON.stringify({ sub: user, sid: session })).toString('base64url') +
  '.fixture';
const binding = passkeyBinding(token(), user)!;
const owner = { isSelf: true, userId: user };
const key = 'privacy.profile.suggest_to_others';
const changed = { [key]: false };
const row = { key, kind: 'BOOLEAN', value: 'false', defaultValue: 'true', explicit: true };
const receipt = { minor: false, settings: [row] };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.token.mockResolvedValue(token());
});
it('preserves unknown future keys and enum values while rejecting malformed/duplicate catalogues', () => {
  const future = {
    key: 'privacy.future.setting',
    kind: 'LEVEL',
    value: 'FUTURE_RULE',
    defaultValue: 'FRIENDS',
    explicit: false,
  };
  expect(readPrivacyCatalogue({ minor: false, settings: [row, future] })).toEqual({
    minor: false,
    settings: [row, future],
  });
  for (const value of [
    { minor: false, settings: [] },
    { minor: 'false', settings: [row] },
    { minor: false, settings: [row, row] },
    { minor: false, settings: [{ ...row, value: 'FALSE' }] },
    { minor: false, settings: [{ ...row, key: '__proto__' }] },
    { minor: false, settings: [{ ...row, kind: 'MISSING' }] },
  ])
    expect(readPrivacyCatalogue(value)).toBeNull();
});
it('withholds sparse mutation on replaced owner/session', async () => {
  mocks.token.mockResolvedValue(token(other));
  expect(await updatePrivacySettings(user, binding, changed)).toMatchObject({
    ok: false,
    code: 'PRIVACY_SAVE_UNCONFIRMED',
  });
  expect(mocks.api).not.toHaveBeenCalled();
  expect(mocks.revalidate).not.toHaveBeenCalled();
});
it('rejects mismatched own profile before the PATCH', async () => {
  mocks.api.mockResolvedValueOnce({ isSelf: true, userId: other });
  expect(await updatePrivacySettings(user, binding, changed)).toMatchObject({
    ok: false,
    code: 'PRIVACY_SAVE_UNCONFIRMED',
  });
  expect(mocks.api).toHaveBeenCalledOnce();
});
it.each([true, false])('confirms only complete exact sparse receipt (%s)', async (complete) => {
  mocks.api
    .mockResolvedValueOnce(owner)
    .mockImplementationOnce((_path: string, options: { onHeaders: (headers: Headers) => void }) => {
      options.onHeaders(
        new Headers(
          complete
            ? { 'content-type': 'application/json' }
            : { 'content-type': 'application/json', 'content-range': 'bytes 0-9/100' },
        ),
      );
      return Promise.resolve(receipt);
    });
  expect(await updatePrivacySettings(user, binding, changed)).toMatchObject({ ok: complete });
  expect(mocks.api).toHaveBeenNthCalledWith(
    2,
    '/api/v1/privacy/settings',
    expect.objectContaining({
      method: 'PATCH',
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      body: { changes: changed },
    }),
  );
  expect(mocks.api).toHaveBeenCalledTimes(2);
  expect(mocks.revalidate).toHaveBeenCalledTimes(complete ? 2 : 0);
});
