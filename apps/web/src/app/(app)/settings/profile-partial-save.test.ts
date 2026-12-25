import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { readProfileScope } from './profile/profile-scope';
import { verifyCurrentStepUpScope } from './security/step-up-actions';
import { updateProfile, updateOnboardingProfile } from './settings-actions';

vi.mock('./profile/profile-scope', () => ({ readProfileScope: vi.fn() }));
vi.mock('./security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));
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
  const data = ownedForm();
  data.set('displayName', self.displayName);
  data.set('handle', self.handle);
  data.set('birthdayVisibilityInitial', 'CLOSE_FRIENDS');
  data.set('birthdayVisibility', visibility);
  return data;
}

function ownedForm() {
  const data = new FormData();
  data.set('expectedProfileUserId', self.userId);
  data.set('expectedProfileBinding', 'fixture-binding');
  return data;
}
function json(value: unknown) {
  return (_route: string, options?: Parameters<typeof api>[1]) => {
    options?.onHeaders?.(new Headers({ 'content-type': 'application/json' }));
    return Promise.resolve(value as never);
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(readProfileScope).mockResolvedValue({ userId: self.userId, handle: self.handle });
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: true });
});

it('returns profile-only acknowledgment and invalidates the committed profile after a privacy refusal', async () => {
  vi.mocked(api).mockImplementationOnce(json(self)).mockRejectedValueOnce(refused);
  expect(await updateProfile({ ok: true }, form())).toEqual({
    ok: false,
    field: 'birthday',
    error: 'settings.profilePage.birthday.visibilityUnconfirmed',
    code: 'PROFILE_SAVE_UNCONFIRMED',
    profileSaved: true,
  });
  expect(vi.mocked(api).mock.calls.map(([route]) => route)).toEqual([path, privacy]);
  expect(vi.mocked(revalidatePath).mock.calls).toEqual([
    ['/settings/profile'],
    ['/u/exact-profile-fixture'],
    ['/', 'layout'],
  ]);
});

it.each([
  undefined,
  null,
  { ...self, isSelf: false },
  { ...self, userId: 'not-a-user-id' },
  { ...self, handle: 'different-profile' },
])(
  'does not confirm or write a second setting without a usable self receipt (%j)',
  async (receipt) => {
    vi.mocked(api).mockImplementationOnce(json(receipt));
    await expect(updateProfile({ ok: true }, form())).resolves.toEqual({
      ok: false,
      error: 'settings.profilePage.saveUnconfirmed',
      code: 'PROFILE_SAVE_UNCONFIRMED',
    });
    expect(vi.mocked(api).mock.calls.map(([route]) => route)).toEqual([path]);
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);

it.each([
  { ...self, displayName: 'Unrelated previous name' },
  { ...self, displayName: undefined },
])(
  'does not confirm a display name or continue to privacy without its matching receipt (%j)',
  async (receipt) => {
    vi.mocked(api).mockImplementationOnce(json(receipt));
    await expect(updateProfile({ ok: true }, form())).resolves.toEqual({
      ok: false,
      error: 'settings.profilePage.saveUnconfirmed',
      code: 'PROFILE_SAVE_UNCONFIRMED',
    });
    expect(vi.mocked(api).mock.calls.map(([route]) => route)).toEqual([path]);
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);

it('accepts the exact trimmed name returned by the native save', async () => {
  const data = form('CLOSE_FRIENDS');
  data.set('displayName', '\u001c  Reviewed name  \u001f');
  vi.mocked(api).mockImplementationOnce(json(self));
  await expect(updateProfile({ ok: true }, data)).resolves.toEqual({ ok: true, saved: true });
  expect(vi.mocked(api).mock.calls.map(([route]) => route)).toEqual([path]);
});

it('does not claim a profile-only rename saved when the old name comes back', async () => {
  vi.mocked(api).mockImplementationOnce(json({ ...self, displayName: 'Previous name' }));
  await expect(updateProfile({ ok: true }, form('CLOSE_FRIENDS'))).resolves.toEqual({
    ok: false,
    error: 'settings.profilePage.saveUnconfirmed',
    code: 'PROFILE_SAVE_UNCONFIRMED',
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('retains the existing behavior for a profile update that did not request a rename', async () => {
  const data = form('CLOSE_FRIENDS');
  data.delete('displayName');
  data.set('bio', 'New bio');
  vi.mocked(api).mockImplementationOnce(json({ ...self, bio: 'New bio' }));
  await expect(updateProfile({ ok: true }, data)).resolves.toEqual({ ok: true, saved: true });
  expect(vi.mocked(api).mock.calls[0]?.[1]?.body).not.toHaveProperty('displayName');
});

it('does not show Saved when a profile-only update has no receipt', async () => {
  vi.mocked(api).mockImplementationOnce(json(undefined));
  await expect(updateProfile({ ok: true }, form('CLOSE_FRIENDS'))).resolves.toEqual({
    ok: false,
    error: 'settings.profilePage.saveUnconfirmed',
    code: 'PROFILE_SAVE_UNCONFIRMED',
  });
  expect(vi.mocked(api).mock.calls.map(([route]) => route)).toEqual([path]);
});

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

const birthday = {
  key: 'privacy.profile.birthday_visibility',
  value: 'NO_ONE',
  kind: 'LEVEL',
  explicit: true,
};

it.each([
  undefined,
  { settings: [] },
  { settings: [null, { ...birthday, key: 'privacy.profile.visibility' }] },
  { settings: [{ ...birthday, value: 'EVERYONE' }] },
  { settings: [{ ...birthday, explicit: false }] },
  { settings: [{ ...birthday, kind: 'FLAG' }] },
  { settings: [birthday, birthday] },
])(
  'does not confirm a birthday change without one exact explicit setting (%j)',
  async (receipt) => {
    vi.mocked(api).mockImplementationOnce(json(self)).mockImplementationOnce(json(receipt));
    expect(await updateProfile({ ok: true }, form())).toEqual({
      ok: false,
      field: 'birthday',
      profileSaved: true,
      error: 'settings.profilePage.birthday.visibilityUnconfirmed',
      code: 'PROFILE_SAVE_UNCONFIRMED',
    });
    expect(vi.mocked(api).mock.calls.map(([route]) => route)).toEqual([path, privacy]);
    expect(vi.mocked(revalidatePath).mock.calls).toEqual([
      ['/settings/privacy'],
      ['/settings/profile'],
      ['/u/exact-profile-fixture'],
      ['/', 'layout'],
    ]);
  },
);

it('keeps the normal full confirmation and privacy revalidation after both saves', async () => {
  vi.mocked(api)
    .mockImplementationOnce(json(self))
    .mockImplementationOnce(json({ settings: [birthday], minor: false }));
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
  vi.mocked(api).mockImplementationOnce(json(self));
  expect(await updateProfile({ ok: true }, form('CLOSE_FRIENDS'))).toEqual({
    ok: true,
    saved: true,
  });
  expect(vi.mocked(api).mock.calls.map(([route]) => route)).toEqual([path]);
  expect(revalidatePath).not.toHaveBeenCalledWith('/settings/privacy');
});

it('sends only explicitly submitted profile fields and preserves a deliberate clear', async () => {
  const data = ownedForm();
  data.set('handle', self.handle);
  data.set('bio', '');
  vi.mocked(api).mockImplementationOnce(
    json({
      ...self,
      bio: undefined,
      workplace: 'Existing workplace',
      education: 'Existing education',
    }),
  );
  expect(await updateProfile({ ok: false }, data)).toEqual({ ok: true, saved: true });
  expect(vi.mocked(api).mock.calls[0]?.[1]?.body).toEqual({ bio: '' });
});

it('does not confirm a stale profile receipt for an explicitly changed field', async () => {
  const data = ownedForm();
  data.set('bio', 'New bio');
  vi.mocked(api).mockImplementationOnce(json({ ...self, bio: 'Previous bio' }));
  expect(await updateProfile({ ok: false }, data)).toEqual({
    ok: false,
    error: 'settings.profilePage.saveUnconfirmed',
    code: 'PROFILE_SAVE_UNCONFIRMED',
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('refuses a missing or stale owner before profile or birthday writes', async () => {
  const data = form();
  data.delete('expectedProfileBinding');
  expect(await updateProfile({ ok: false }, data)).toMatchObject({
    ok: false,
    code: 'PROFILE_SAVE_UNCONFIRMED',
  });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(readProfileScope).mockResolvedValueOnce(null);
  expect(await updateProfile({ ok: false }, form())).toMatchObject({
    ok: false,
    code: 'PROFILE_SAVE_UNCONFIRMED',
  });
  expect(api).not.toHaveBeenCalled();
});

it('omits untouched fields and retains deliberate clears', async () => {
  const data = form('CLOSE_FRIENDS');
  data.set('initial-displayName', self.displayName);
  data.set('bio', '  ');
  data.set('initial-bio', 'previous bio');
  data.set('workplace', 'other tab initial value');
  data.set('initial-workplace', 'other tab initial value');
  vi.mocked(api).mockImplementationOnce(
    json({ ...self, bio: null, workplace: 'changed elsewhere' }),
  );
  expect(await updateProfile({ ok: false }, data)).toEqual({ ok: true, saved: true });
  expect(vi.mocked(api).mock.calls[0]?.[1]?.body).toEqual({ bio: '' });
});

it('never sends an empty patch for unchanged fields', async () => {
  const data = form('CLOSE_FRIENDS');
  data.set('initial-displayName', self.displayName);
  expect(await updateProfile({ ok: false }, data)).toEqual({ ok: true, saved: true });
  expect(api).not.toHaveBeenCalled();
});

const ordered = [{ url: 'https://one.example', label: 'One' }, { url: 'https://two.example' }];
it.each([
  { ...self, links: [...ordered].reverse(), websiteUrl: ordered[0]?.url, showBirthYear: true },
  { ...self, links: ordered, websiteUrl: ordered[1]?.url, showBirthYear: true },
  { ...self, links: ordered, websiteUrl: ordered[0]?.url, showBirthYear: false },
])('does not confirm stale ordered links, website mirror, or year receipt', async (receipt) => {
  const data = form('CLOSE_FRIENDS');
  data.set('initial-displayName', self.displayName);
  data.set('links', JSON.stringify(ordered));
  data.set('initial-links', '[]');
  data.set('showBirthYearShown', '1');
  data.set('showBirthYear', 'on');
  data.set('initial-showBirthYear', 'false');
  vi.mocked(api).mockImplementationOnce(json(receipt));
  expect(await updateProfile({ ok: false }, data)).toMatchObject({
    ok: false,
    code: 'PROFILE_SAVE_UNCONFIRMED',
  });
  expect(vi.mocked(api).mock.calls[0]?.[1]?.body).toEqual({ links: ordered, showBirthYear: true });
});

it('never continues to birthday privacy if owner changed after exact profile receipt', async () => {
  vi.mocked(api).mockImplementationOnce(json(self));
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValueOnce({ ok: false });
  expect(await updateProfile({ ok: false }, form())).toMatchObject({
    ok: false,
    profileSaved: true,
    code: 'PROFILE_SAVE_UNCONFIRMED',
  });
  expect(vi.mocked(api).mock.calls.map(([route]) => route)).toEqual([path]);
});

it('guide exact profile save confirms durable fields without Flight invalidation', async () => {
  const data = ownedForm();
  data.set('handle', self.handle);
  data.set('bio', '');
  vi.mocked(api).mockImplementationOnce(json({ ...self, bio: null }));
  expect(await updateOnboardingProfile({ ok: false }, data)).toEqual({ ok: true, saved: true });
  expect(vi.mocked(api).mock.calls[0]?.[1]?.body).toEqual({ bio: '' });
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('guide wrapper refuses fields outside its own allowed sparse profile form', async () => {
  const data = ownedForm();
  data.set('birthdayVisibility', 'EVERYONE');
  expect(await updateOnboardingProfile({ ok: false }, data)).toMatchObject({ ok: false });
  expect(api).not.toHaveBeenCalled();
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('guide wrapper does not acknowledge a stale profile receipt', async () => {
  const data = ownedForm();
  data.set('bio', 'new');
  vi.mocked(api).mockImplementationOnce(json({ ...self, bio: 'old' }));
  expect(await updateOnboardingProfile({ ok: false }, data)).toMatchObject({
    ok: false,
    code: 'PROFILE_SAVE_UNCONFIRMED',
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});
