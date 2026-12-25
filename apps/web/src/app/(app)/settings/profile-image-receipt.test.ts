import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { updateProfileImage } from './settings-actions';
import { verifyCurrentStepUpScope } from './security/step-up-actions';
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
vi.mock('./security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const account = '0195cbb9-ec7a-7501-b234-2ed90fd4c209';
const asset = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const other = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const self = { isSelf: true, userId: account, handle: 'fixture' };
const call = vi.mocked(api);
const uncertain = { ok: false, code: 'PROFILE_MEDIA_REVIEW' };
const image = { id: asset, status: 'PROCESSING' };
const attach = () => updateProfileImage('avatar', asset, account, 'fixture-binding', null);
function json(value: unknown, headers = new Headers({ 'content-type': 'application/json' })) {
  return (_path: string, options?: Parameters<typeof api>[1]) => {
    options?.onHeaders?.(headers);
    return Promise.resolve(value as never);
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: true });
});
describe('profile image current-owner association', () => {
  it('acknowledges exact native attachment and own durable readback, even while processing', async () => {
    call
      .mockImplementationOnce(json(self))
      .mockImplementationOnce(json({ ...self, avatarMediaId: asset }))
      .mockImplementationOnce(json({ ...self, avatarMediaId: asset, avatar: image }));
    expect(await attach()).toEqual({ ok: true, association: { assetId: asset, image } });
    expect(call).toHaveBeenNthCalledWith(
      2,
      '/api/v1/users/me/profile',
      expect.objectContaining({
        method: 'PATCH',
        body: { avatarMediaId: asset },
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
      }),
    );
    expect(call.mock.calls.map(([path]) => path)).toEqual([
      '/api/v1/users/me',
      '/api/v1/users/me/profile',
      '/api/v1/users/me',
    ]);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
  it('never writes when the rendered session is stale or the own profile is unavailable', async () => {
    vi.mocked(verifyCurrentStepUpScope).mockResolvedValueOnce({ ok: false });
    expect(await attach()).toEqual(uncertain);
    expect(call).not.toHaveBeenCalled();
    call.mockImplementationOnce(json({ ...self, userId: other }));
    expect(await attach()).toEqual(uncertain);
    expect(call).toHaveBeenCalledTimes(1);
  });
  it('does not replace another currently attached avatar from a stale view', async () => {
    call.mockImplementationOnce(json({ ...self, avatarMediaId: other }));
    expect(await attach()).toEqual(uncertain);
    expect(call).toHaveBeenCalledOnce();
  });
  it.each([self, { ...self, coverMediaId: null, cover: null }])(
    'confirms native omitted or null fields for a cleared cover only after own readback',
    async (receipt) => {
      call
        .mockImplementationOnce(json({ ...self, coverMediaId: asset }))
        .mockImplementationOnce(json(receipt))
        .mockImplementationOnce(json(receipt));
      expect(await updateProfileImage('cover', null, account, 'fixture-binding', asset)).toEqual({
        ok: true,
        association: { assetId: null, image: null },
      });
      expect(call).toHaveBeenNthCalledWith(
        2,
        '/api/v1/users/me/profile',
        expect.objectContaining({
          method: 'PATCH',
          body: { clearCover: true },
          expectedStatus: 200,
          noRetry: true,
          rejectRedirect: true,
        }),
      );
    },
  );
  it.each([
    undefined,
    { ...self, avatarMediaId: other },
    { ...self, coverMediaId: asset },
    { ...self, userId: other, avatarMediaId: asset },
    { ...self, handle: null, avatarMediaId: asset },
    { ...self, isSelf: false, avatarMediaId: asset },
    { ...self, avatarMediaId: asset, avatar: { id: other } },
  ])('refuses an ambiguous or foreign attachment projection', async (receipt) => {
    call.mockImplementationOnce(json(self)).mockImplementationOnce(json(receipt));
    expect(await attach()).toEqual(uncertain);
    expect(call).toHaveBeenCalledTimes(2);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
  it('does not confirm removal when the durable association still exists', async () => {
    call
      .mockImplementationOnce(json({ ...self, coverMediaId: asset }))
      .mockImplementationOnce(json(self))
      .mockImplementationOnce(json({ ...self, coverMediaId: other }));
    expect(await updateProfileImage('cover', null, account, 'fixture-binding', asset)).toEqual(
      uncertain,
    );
    expect(revalidatePath).not.toHaveBeenCalled();
  });
  it.each([200, 204, 408, 503])('does not replay an ambiguous PATCH status %i', async (status) => {
    call
      .mockImplementationOnce(json(self))
      .mockRejectedValueOnce(new ApiError(status, undefined, 'ambiguous'));
    expect(await attach()).toEqual(uncertain);
    expect(call).toHaveBeenCalledTimes(2);
  });
  it('refuses a partial receipt even with a matching asset ID', async () => {
    call
      .mockImplementationOnce(json(self))
      .mockImplementationOnce(
        json(
          { ...self, avatarMediaId: asset },
          new Headers({ 'content-type': 'application/json', 'content-range': 'bytes 0-1/20' }),
        ),
      );
    expect(await attach()).toEqual(uncertain);
    expect(call).toHaveBeenCalledTimes(2);
  });
});
