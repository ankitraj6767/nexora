import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { confirmTotp } from './security-actions';

vi.mock('./step-up-actions', () => ({
  verifyCurrentStepUpScope: vi.fn(() => Promise.resolve({ ok: true })),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/session', () => ({
  getAccessToken: vi.fn(() => Promise.resolve('synthetic-session')),
  getRefreshToken: vi.fn(() => Promise.resolve('must-not-refresh')),
  clearSession: vi.fn(),
  setSession: vi.fn(),
  toSessionTokens: vi.fn(),
}));

const fetchMock = vi.fn<typeof fetch>();
const codes = [...'23456789AB'].map((char) => `ZZZ${char}-YYYY-XXXX`);
const receipt = { codes, shownOnce: true };
const unconfirmed = {
  ok: false,
  error: 'Could not confirm authenticator setup. Reload to check whether it is on.',
  code: 'TOTP_CONFIRM_UNCONFIRMED',
};

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

it('shows the one-time recovery set only from a complete confirmed response', async () => {
  fetchMock.mockResolvedValueOnce(Response.json(receipt));
  expect(await confirmTotp('fixture-owner', 'fixture-binding', '123 456')).toEqual({
    ok: true,
    codes,
  });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('/api/v1/auth/mfa/totp/confirm'),
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ code: '123456' }),
      redirect: 'error',
      cache: 'no-store',
    }),
  );
  expect(revalidatePath).not.toHaveBeenCalled(); // the exact one-time codes precede a deliberate document read
});

it.each([201, 202, 206, 502])('does not expose a set on status %s', async (status) => {
  fetchMock.mockResolvedValue(Response.json(receipt, { status }));
  expect(await confirmTotp('fixture-owner', 'fixture-binding', '123 456')).toEqual(unconfirmed);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it.each([
  ['partial', Response.json(receipt, { headers: { 'content-range': 'bytes 0-10/100' } })],
  [
    'wrong media',
    new Response(JSON.stringify(receipt), {
      headers: { 'content-type': 'text/plain' },
    }),
  ],
  ['broken JSON', new Response('{', { headers: { 'content-type': 'application/json' } })],
  ['incomplete set', Response.json({ ...receipt, codes: codes.slice(1) })],
  ['duplicate', Response.json({ ...receipt, codes: [codes[1], ...codes.slice(1)] })],
  ['invalid code', Response.json({ ...receipt, codes: ['ZZZ0-YYYY-XXXX', ...codes.slice(1)] })],
  ['trailing newline', Response.json({ ...receipt, codes: [codes[0] + '\n', ...codes.slice(1)] })],
  ['missing one-time marker', Response.json({ codes })],
  ['wrong one-time marker', Response.json({ ...receipt, shownOnce: false })],
])('does not expose codes on a %s receipt', async (_label, reply) => {
  fetchMock.mockResolvedValueOnce(reply);
  expect(await confirmTotp('fixture-owner', 'fixture-binding', '123 456')).toEqual(unconfirmed);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not repeat an uncertain enrollment', async () => {
  fetchMock.mockRejectedValue(new TypeError('synthetic interruption'));
  expect(await confirmTotp('fixture-owner', 'fixture-binding', '123 456')).toEqual(unconfirmed);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('preserves an explicit incorrect-code response and does not retry the POST', async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json(
      { error: { code: 'OTP_INVALID', message: 'That code is incorrect.' } },
      { status: 401 },
    ),
  );
  expect(await confirmTotp('fixture-owner', 'fixture-binding', '123 456')).toEqual({
    ok: false,
    code: 'OTP_INVALID',
    error: 'That code is incorrect.',
  });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not send an invalid confirmation code', async () => {
  expect(await confirmTotp('fixture-owner', 'fixture-binding', '123')).toMatchObject({ ok: false });
  expect(fetchMock).not.toHaveBeenCalled();
});
