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
  'does not offer an unsupported PAGE or unscoped COMMUNITY as a successful report: %s',
  async (unsupported) => {
    expect(
      await fileReport(unsupported as ReportTarget, target, 'SPAM', '', false, 'SYNTHETIC', viewer),
    ).toEqual({ ok: false, code: 'REPORT_SCOPE_CHANGED' });
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

const communityOwner = '30000000-0000-4000-8000-000000000001';
const shell = {
  id: target,
  ownerId: communityOwner,
  visibility: 'RESTRICTED',
  viewerBanned: false,
  canRead: false,
  quarantined: true,
};
const fileCommunity = () =>
  fileReport(
    'COMMUNITY',
    target,
    'SPAM',
    ' private fixture text ',
    false,
    'COMMUNITY_SHELL',
    viewer,
    communityOwner,
  );
function communityReads(value: unknown = shell) {
  fetchMock
    .mockResolvedValueOnce(Response.json({ userId: viewer }))
    .mockResolvedValueOnce(Response.json(value));
}
it('canonical visible restricted community shell may report without content access, exact current owner, native201', async () => {
  communityReads();
  fetchMock.mockResolvedValueOnce(
    Response.json({ ...receipt, escalated: true, contentLimited: false }, { status: 201 }),
  );
  expect(await fileCommunity()).toEqual({ ok: true });
  expect(fetchMock).toHaveBeenNthCalledWith(
    2,
    expect.stringContaining(`/api/v1/communities/${target}`),
    expect.objectContaining({ method: 'GET', redirect: 'error' }),
  );
  expect(fetchMock).toHaveBeenNthCalledWith(
    3,
    expect.stringContaining('/api/v1/reports'),
    expect.objectContaining({
      method: 'POST',
      redirect: 'error',
      body: JSON.stringify({
        reason: 'SPAM',
        targetType: 'COMMUNITY',
        targetId: target,
        detail: 'private fixture text',
        alsoBlock: false,
        sourceSurface: 'COMMUNITY_SHELL',
      }),
    }),
  );
  expect(fetchMock).toHaveBeenCalledTimes(3);
});
it('authorized current private active member reports the canonical shell, not a guessed owner profile', async () => {
  communityReads({ ...shell, visibility: 'PRIVATE', viewerRole: 'MEMBER', canRead: true });
  fetchMock.mockResolvedValueOnce(Response.json(receipt, { status: 201 }));
  expect(await fileCommunity()).toEqual({ ok: true });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});
it.each([
  { ownerId: viewer },
  { ownerId: '40000000-0000-4000-8000-000000000001' },
  { id: viewer },
  { viewerRole: 'OWNER' },
  { visibility: 'PRIVATE' },
  { visibility: 'PRIVATE', viewerRole: 'MEMBER', canRead: true, viewerBanned: true },
  { visibility: 'UNKNOWN' },
])('hidden/own/changed community shell %j sends no report mutation', async (patch) => {
  communityReads({ ...shell, ...patch });
  expect(await fileCommunity()).toEqual({ ok: false, code: 'REPORT_SCOPE_CHANGED' });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
it('community report cannot request a guessed block or change source scope', async () => {
  expect(
    await fileReport(
      'COMMUNITY',
      target,
      'SPAM',
      '',
      true,
      'COMMUNITY_SHELL',
      viewer,
      communityOwner,
    ),
  ).toEqual({ ok: false, code: 'REPORT_SCOPE_CHANGED' });
  expect(
    await fileReport('COMMUNITY', target, 'SPAM', '', false, 'PROFILE', viewer, communityOwner),
  ).toEqual({ ok: false, code: 'REPORT_SCOPE_CHANGED' });
  expect(fetchMock).not.toHaveBeenCalled();
});
it.each([403, 404, 409])(
  'community changed current authority or canonical case conflict %s is review-only',
  async (status) => {
    communityReads();
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: { code: 'CONFLICT', message: 'Private fixture detail' } }, { status }),
    );
    expect(await fileCommunity()).toEqual({ ok: false, code: 'REPORT_SCOPE_CHANGED' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  },
);
it('duplicate exact canonical COMMUNITY is a known existing report, never a new success or private field', async () => {
  communityReads();
  fetchMock.mockResolvedValueOnce(
    Response.json(
      { error: { code: 'ALREADY_REPORTED', message: 'Already reported' } },
      { status: 409 },
    ),
  );
  expect(await fileCommunity()).toEqual({ ok: false, code: 'ALREADY_REPORTED' });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});
it('lost canonical community receipt never retries', async () => {
  communityReads();
  fetchMock.mockRejectedValueOnce(new TypeError('lost'));
  expect(await fileCommunity()).toEqual(unconfirmed);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});
