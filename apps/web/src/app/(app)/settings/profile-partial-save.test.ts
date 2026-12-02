import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { updateProfile } from './settings-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));

const path = '/api/v1/users/me/profile';
const privacy = '/api/v1/privacy/settings';
const self = {
  userId: '0191bedb-95c0-7000-8000-000000000002',
  handle: 'exact-profile-fixture',
  displayName: 'Reviewed name',
  isSelf: true,
};
const refused = new ApiError(
  503,
  { error: { code: 'UNAVAILABLE', message: 'Check birthday visibility.' } },
  'error',
);

function form(visibility = 'NO_ONE') {
  const data = new FormData();
  data.set('displayName', self.displayName);
  data.set('handle', self.handle);
  data.set('birthdayVisibilityInitial', 'CLOSE_FRIENDS');
  data.set('birthdayVisibility', visibility);
  return data;
}

beforeEach(() => vi.resetAllMocks());

it('returns profile-only acknowledgment and invalidates the committed profile after a privacy refusal', async () => {
  vi.mocked(api).mockResolvedValueOnce(self).mockRejectedValueOnce(refused);
  expect(await updateProfile({ ok: true }, form())).toEqual({
    ok: false,
    field: 'birthday',
    error: 'Check birthday visibility.',
    profileSaved: true,
  });
  expect(vi.mocked(api).mock.calls.map(([route]) => route)).toEqual([path, privacy]);
  expect(vi.mocked(revalidatePath).mock.calls).toEqual([
    ['/settings/profile'],
    ['/u/exact-profile-fixture'],
    ['/', 'layout'],
  ]);
});

it.each([null, { ...self, isSelf: false }])(
  'does not claim a profile-only receipt from unexpected native data (%j)',
  async (receipt) => {
    vi.mocked(api).mockResolvedValueOnce(receipt).mockRejectedValueOnce(refused);
    const result = await updateProfile({ ok: true }, form());
    expect(result).toEqual({ ok: false, field: 'birthday', error: 'Check birthday visibility.' });
    expect(api).toHaveBeenCalledTimes(2);
  },
);

it('does not write birthday visibility or invalidate anything when the profile write was refused', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(
      400,
      {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Required',
          details: [{ field: 'displayName', code: 'BLANK', message: 'Required' }],
        },
      },
      'error',
    ),
  );
  expect(await updateProfile({ ok: true }, form())).toEqual({
    ok: false,
    field: 'displayName',
    code: 'BLANK',
    error: 'settings.displayNameBlank',
  });
  expect(vi.mocked(api).mock.calls.map(([route]) => route)).toEqual([path]);
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('keeps the normal full confirmation and privacy revalidation after both saves', async () => {
  vi.mocked(api).mockResolvedValueOnce(self).mockResolvedValueOnce({});
  expect(await updateProfile({ ok: true }, form())).toEqual({ ok: true, saved: true });
  expect(vi.mocked(api).mock.calls.map(([route]) => route)).toEqual([path, privacy]);
  expect(vi.mocked(revalidatePath).mock.calls).toEqual([
    ['/settings/privacy'],
    ['/settings/profile'],
    ['/u/exact-profile-fixture'],
    ['/', 'layout'],
  ]);
});

it('does not resubmit the separate privacy setting when it did not change', async () => {
  vi.mocked(api).mockResolvedValueOnce(self);
  expect(await updateProfile({ ok: true }, form('CLOSE_FRIENDS'))).toEqual({
    ok: true,
    saved: true,
  });
  expect(vi.mocked(api).mock.calls.map(([route]) => route)).toEqual([path]);
  expect(revalidatePath).not.toHaveBeenCalledWith('/settings/privacy');
});
