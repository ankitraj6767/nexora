import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fileReport, type ReportTarget } from './report-actions';

vi.mock('@/lib/session', () => ({
  getAccessToken: vi.fn(() => Promise.resolve('synthetic-session')),
  getRefreshToken: vi.fn(() => Promise.resolve('must-not-refresh')),
  clearSession: vi.fn(),
  setSession: vi.fn(),
  toSessionTokens: vi.fn(),
}));

const target = '10000000-0000-4000-8000-000000000001';
const viewer = '20000000-0000-4000-8000-000000000001';
const receipt = {
  reportId: '10000000-0000-4000-8000-000000000002',
  caseId: '10000000-0000-4000-8000-000000000003',
  severity: 2,
  escalated: false,
  contentLimited: false,
};
const unconfirmed = {
  ok: false,
  code: 'REPORT_WRITE_UNCONFIRMED',
  error: 'We could not confirm whether your report was received.',
};
const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());
const file = () => {
  // A fresh exact owner GET is a prerequisite, not a replay of the report mutation.
  return fileReport('POST', target, 'SPAM', ' private fixture text ', false, 'POST', viewer);
};

it('confirms only the submission, without exposing receipt or moderation fields', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ userId: viewer })).mockResolvedValueOnce(
    Response.json(receipt, {
      status: 201,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    }),
  );
  expect(await file()).toEqual({ ok: true });
  expect(fetchMock).toHaveBeenNthCalledWith(
    1,
    expect.stringContaining('/api/v1/users/me'),
    expect.objectContaining({ method: 'GET' }),
  );
  expect(fetchMock).toHaveBeenNthCalledWith(
    2,
    expect.stringContaining('/api/v1/reports'),
    expect.objectContaining({
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      body: JSON.stringify({
        reason: 'SPAM',
        targetType: 'POST',
        targetId: target,
        detail: 'private fixture text',
        alsoBlock: false,
        sourceSurface: 'POST',
      }),
    }),
  );
});

const wrongResponses: ResponseInit[] = [
  { status: 200 },
  { status: 202 },
  { status: 206 },
  { status: 502 },
  { status: 201, headers: { 'content-type': 'text/plain' } },
  { status: 201, headers: { 'content-range': 'bytes 0-5/18' } },
];
it.each(wrongResponses)('does not confirm ambiguous status or headers: %o', async (init) => {
  fetchMock
    .mockResolvedValueOnce(Response.json({ userId: viewer }))
    .mockResolvedValueOnce(Response.json(receipt, init));
  expect(await file()).toEqual(unconfirmed);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it.each([
  null,
  {},
  { reportId: receipt.reportId },
  { ...receipt, reportId: null },
  { ...receipt, reportId: '../unrelated' },
  { ...receipt, caseId: 'not-a-uuid' },
  { ...receipt, severity: 3.5 },
  { ...receipt, escalated: 'false' },
  { ...receipt, contentLimited: null },
])('does not confirm malformed receipt: %o', async (body) => {
  fetchMock
    .mockResolvedValueOnce(Response.json({ userId: viewer }))
    .mockResolvedValueOnce(Response.json(body, { status: 201 }));
  expect(await file()).toEqual(unconfirmed);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it.each([401, 409, 429])('does not refresh or replay a refused POST (%s)', async (status) => {
  fetchMock
    .mockResolvedValueOnce(Response.json({ userId: viewer }))
    .mockResolvedValueOnce(
      Response.json(
        { error: { code: 'REFUSED', message: 'Could not file this report.' } },
        { status },
      ),
    );
  expect(await file()).toEqual({
    ok: false,
    error: 'Could not file this report.',
    code: 'REFUSED',
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('leaves an interrupted request unconfirmed, with a single call', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json({ userId: viewer }))
    .mockRejectedValueOnce(new TypeError('interrupted'));
  expect(await file()).toEqual(unconfirmed);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('does not send a report with no reason', async () => {
  expect(await fileReport('POST', target, ' ', '', false, 'POST', viewer)).toEqual({
    ok: false,
    error: 'Choose a reason so we know what to look for.',
  });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('a report draft from a different current viewer cannot file or expose a receipt', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ userId: target }));
  expect(await file()).toEqual({ ok: false, code: 'REPORT_SCOPE_CHANGED' });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith(
    expect.stringContaining('/api/v1/users/me'),
    expect.objectContaining({ method: 'GET' }),
  );
});

it.each(['COMMENT', 'MESSAGE', 'STORY', 'SHORT_VIDEO'] as const)(
  'confirms only the exact supported privacy-gated %s submission',
  async (targetType) => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ userId: viewer }))
      .mockResolvedValueOnce(Response.json(receipt, { status: 201 }));
    expect(await fileReport(targetType, target, 'SPAM', '', false, 'SYNTHETIC', viewer)).toEqual({
      ok: true,
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('/api/v1/reports'),
      expect.objectContaining({
        method: 'POST',
        redirect: 'error',
        body: JSON.stringify({
          reason: 'SPAM',
          targetType,
          targetId: target,
          alsoBlock: false,
          sourceSurface: 'SYNTHETIC',
        }),
      }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  },
);
it.each(['COMMUNITY', 'PAGE'])(
  'does not offer an unsupported target as a successful report: %s',
  async (unsupported) => {
    expect(
      await fileReport(unsupported as ReportTarget, target, 'SPAM', '', false, 'SYNTHETIC', viewer),
    ).toEqual({ ok: false, code: 'REPORT_SCOPE_CHANGED' });
    expect(fetchMock).not.toHaveBeenCalled();
  },
);
