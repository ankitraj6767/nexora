import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setCategoryChannels } from './notification-actions';

vi.mock('@/lib/session', () => ({
  getAccessToken: vi.fn(() => Promise.resolve('synthetic-session')),
  getRefreshToken: vi.fn(() => Promise.resolve('must-not-refresh')),
  clearSession: vi.fn(),
  setSession: vi.fn(),
  toSessionTokens: vi.fn(),
}));

const fetchMock = vi.fn<typeof fetch>();
const channels = { inApp: true, push: false, email: false };
const view = {
  categories: [{ category: 'FOLLOW', ...channels }],
  previewMode: 'SENDER_ONLY',
  quietHoursStart: null,
  quietHoursEnd: null,
  pushAvailable: false,
  emailAvailable: false,
  customised: true,
};
const send = () => setCategoryChannels('FOLLOW', channels);
const uncertain = { ok: false, error: 'We could not save that change.' };

beforeEach(() => {
  vi.clearAllMocks();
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
  expect(await send()).toEqual({ ok: false, error: 'Sign in again.', code: 'UNAUTHORIZED' });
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
