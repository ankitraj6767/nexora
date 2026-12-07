import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { updateProfileImage } from './settings-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const account = '0195cbb9-ec7a-7501-b234-2ed90fd4c209';
const asset = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const other = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const self = { isSelf: true, userId: account, handle: 'fixture' };
const call = vi.mocked(api);
const uncertain = { ok: false, error: 'settings.profilePage.saveUnconfirmed' };

beforeEach(() => {
  vi.resetAllMocks();
});

describe('profile image receipt', () => {
  it('accepts an attached avatar by its ID even while the upload is processing', async () => {
    call.mockResolvedValueOnce({ ...self, avatarMediaId: asset });
    expect(await updateProfileImage('avatar', asset, account)).toEqual({ ok: true });
    expect(call).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me/profile', {
      method: 'PATCH',
      body: { avatarMediaId: asset },
      expectedStatus: 200,
    });
    expect(revalidatePath).toHaveBeenCalledWith('/settings/profile');
    expect(revalidatePath).toHaveBeenCalledWith('/', 'layout');
  });

  it('allows the optional onboarding photo when the previous profile read was unavailable', async () => {
    call.mockResolvedValueOnce({ ...self, avatarMediaId: asset });
    expect(await updateProfileImage('avatar', asset)).toEqual({ ok: true });
  });

  it.each([self, { ...self, coverMediaId: null, cover: null }])(
    'accepts the native omitted or null fields for a cleared cover',
    async (receipt) => {
      call.mockResolvedValueOnce(receipt);
      expect(await updateProfileImage('cover', null, account)).toEqual({ ok: true });
      expect(call).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me/profile', {
        method: 'PATCH',
        body: { clearCover: true },
        expectedStatus: 200,
      });
    },
  );

  it.each([
    undefined,
    { ...self, avatarMediaId: other },
    { ...self, coverMediaId: asset },
    { ...self, userId: other, avatarMediaId: asset },
    { ...self, handle: null, avatarMediaId: asset },
    { ...self, isSelf: false, avatarMediaId: asset },
  ])('does not claim a save or refresh after an ambiguous projection', async (receipt) => {
    call.mockResolvedValueOnce(receipt);
    expect(await updateProfileImage('avatar', asset, account)).toEqual(uncertain);
    expect(call).toHaveBeenCalledTimes(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('does not claim a removal if the media is still present', async () => {
    call.mockResolvedValueOnce({ ...self, cover: { mediaAssetId: asset } });
    expect(await updateProfileImage('cover', null, account)).toEqual(uncertain);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each([200, 204, 408, 503])('does not retry an ambiguous status %i', async (status) => {
    call.mockRejectedValueOnce(new ApiError(status, undefined, 'ambiguous'));
    expect(await updateProfileImage('avatar', asset, account)).toEqual(uncertain);
    expect(call).toHaveBeenCalledTimes(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('keeps an explicit native authorization error', async () => {
    call.mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'));
    expect(await updateProfileImage('avatar', asset, account)).toMatchObject({
      ok: false,
      error: 'Denied',
    });
  });
});
