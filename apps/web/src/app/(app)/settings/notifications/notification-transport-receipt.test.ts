import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  setCategoryChannels,
  setNotificationDelivery,
  type NotificationPreferencesView,
} from './notification-actions';
import { readNotificationPreferences } from './notification-read';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
vi.mock('./notification-read', () => ({ readNotificationPreferences: vi.fn() }));
vi.mock('../security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));

vi.mock('@/lib/session', () => ({
  getAccessToken: vi.fn(() => Promise.resolve('synthetic-session')),
  getRefreshToken: vi.fn(() => Promise.resolve('must-not-refresh')),
  clearSession: vi.fn(),
  setSession: vi.fn(),
  toSessionTokens: vi.fn(),
}));

const fetchMock = vi.fn<typeof fetch>();
const channels = { inApp: true, push: false, email: false };
const view: NotificationPreferencesView = {
  categories: [{ category: 'FOLLOW', ...channels }],
  previewMode: 'SENDER_ONLY',
  quietHoursStart: null,
  quietHoursEnd: null,
  pushAvailable: false,
  emailAvailable: false,
  customised: true,
};
const before = { ...channels, inApp: false };
const send = () =>
  setCategoryChannels('fixture-owner', 'fixture-binding', 'FOLLOW', before, channels);
const uncertain = { ok: false, code: 'NOTIFICATION_PREFS_REVIEW' };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(readNotificationPreferences).mockResolvedValue({
    ...view,
    categories: [{ category: 'FOLLOW', ...before }],
  });
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: true });
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

it('accepts complete JSON and writes only the one deliberate category', async () => {
  fetchMock.mockResolvedValueOnce(Response.json(view));
  expect(await send()).toEqual({ ok: true, view });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('/api/v1/users/me/notification-preferences'),
    expect.objectContaining({
      method: 'PATCH',
      redirect: 'error',
      cache: 'no-store',
      body: JSON.stringify({ categories: { FOLLOW: ['IN_APP'] } }),
    }),
  );
});

const uncertainResponses: ResponseInit[] = [
  { status: 202 },
  { status: 206 },
  { status: 502 },
  { status: 200, headers: { 'content-type': 'text/plain' } },
  { status: 200, headers: { 'content-range': 'bytes 0-10/64' } },
];
it.each(uncertainResponses)(
  'does not accept an unexpected or partial transport reply',
  async (init) => {
    fetchMock.mockResolvedValueOnce(Response.json(view, init));
    expect(await send()).toEqual(uncertain);
    expect(fetchMock).toHaveBeenCalledOnce();
  },
);

it.each([
  null,
  [],
  { ...view, categories: 'invalid' },
  { ...view, categories: [view.categories[0], view.categories[0]] },
  { ...view, categories: [{ ...view.categories[0], email: 'false' }] },
  { ...view, categories: [{ ...view.categories[0], category: 'constructor' }] },
  { ...view, pushAvailable: 'true' },
  { ...view, customised: null },
  { ...view, quietHoursStart: 23, quietHoursEnd: null },
  { ...view, quietHoursStart: -1, quietHoursEnd: 20 },
])('does not accept an ambiguous or malformed settings view', async (body) => {
  fetchMock.mockResolvedValueOnce(Response.json(body));
  expect(await send()).toEqual(uncertain);
  expect(fetchMock).toHaveBeenCalledOnce();
});

it('preserves auth denial without replaying or refreshing a write', async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in again.' } }, { status: 401 }),
  );
  expect(await send()).toEqual(uncertain);
  expect(fetchMock).toHaveBeenCalledOnce();
});

it('does not automatically resend an interrupted settings write', async () => {
  fetchMock.mockRejectedValueOnce(new TypeError('interrupted'));
  expect(await send()).toEqual(uncertain);
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    expect.any(String),
    expect.objectContaining({ redirect: 'error' }),
  );
});

it('refuses a stale current owner before catalogue or mutation', async () => {
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValueOnce({ ok: false });
  expect(await send()).toEqual(uncertain);
  expect(readNotificationPreferences).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});
it('refuses a known stale category baseline before mutation', async () => {
  vi.mocked(readNotificationPreferences).mockResolvedValueOnce(view);
  expect(await send()).toEqual(uncertain);
  expect(fetchMock).not.toHaveBeenCalled();
});
it('does not confirm a receipt with any of the other channel flags stale', async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json({ ...view, categories: [{ category: 'FOLLOW', ...channels, email: true }] }),
  );
  expect(await send()).toEqual(uncertain);
  expect(fetchMock).toHaveBeenCalledOnce();
});

it('saves one exact preview without changing categories or quiet hours', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ ...view, previewMode: 'GENERIC' }));
  expect(
    await setNotificationDelivery('fixture-owner', 'fixture-binding', {
      kind: 'preview',
      before: 'SENDER_ONLY',
      value: 'GENERIC',
    }),
  ).toMatchObject({ ok: true, view: { previewMode: 'GENERIC' } });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    expect.any(String),
    expect.objectContaining({
      body: JSON.stringify({ previewMode: 'GENERIC' }),
      method: 'PATCH',
      redirect: 'error',
    }),
  );
});
it.each([
  { start: 22, end: 7 },
  { start: 9, end: 9 },
])('saves a complete overnight or all-day quiet window', async (value) => {
  fetchMock.mockResolvedValueOnce(
    Response.json({ ...view, quietHoursStart: value.start, quietHoursEnd: value.end }),
  );
  expect(
    await setNotificationDelivery('fixture-owner', 'fixture-binding', {
      kind: 'quiet',
      before: { start: null, end: null },
      value,
    }),
  ).toMatchObject({ ok: true, view: { quietHoursStart: value.start, quietHoursEnd: value.end } });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    expect.any(String),
    expect.objectContaining({
      body: JSON.stringify({ quietHoursStart: value.start, quietHoursEnd: value.end }),
    }),
  );
});
it('clears the exact own current quiet window only through explicit clear', async () => {
  vi.mocked(readNotificationPreferences).mockResolvedValueOnce({
    ...view,
    quietHoursStart: 22,
    quietHoursEnd: 7,
  });
  fetchMock.mockResolvedValueOnce(Response.json(view));
  expect(
    await setNotificationDelivery('fixture-owner', 'fixture-binding', {
      kind: 'quiet',
      before: { start: 22, end: 7 },
      value: { start: null, end: null },
    }),
  ).toMatchObject({ ok: true });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    expect.any(String),
    expect.objectContaining({ body: JSON.stringify({ clearQuietHours: true }) }),
  );
});
it('does not write a partial, stale, or malformed quiet setting', async () => {
  expect(
    await setNotificationDelivery('fixture-owner', 'fixture-binding', {
      kind: 'quiet',
      before: { start: null, end: null },
      value: { start: 2, end: null },
    }),
  ).toEqual(uncertain);
  expect(
    await setNotificationDelivery('fixture-owner', 'fixture-binding', {
      kind: 'quiet',
      before: { start: 10, end: 11 },
      value: { start: 12, end: 13 },
    }),
  ).toEqual(uncertain);
  expect(fetchMock).not.toHaveBeenCalled();
});
it('does not acknowledge an unrelated quiet or preview receipt', async () => {
  fetchMock.mockResolvedValueOnce(Response.json(view));
  expect(
    await setNotificationDelivery('fixture-owner', 'fixture-binding', {
      kind: 'preview',
      before: 'SENDER_ONLY',
      value: 'GENERIC',
    }),
  ).toEqual(uncertain);
  expect(fetchMock).toHaveBeenCalledOnce();
});
