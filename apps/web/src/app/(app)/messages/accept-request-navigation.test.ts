import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import {
  acceptMessageRequest,
  declineMessageRequest,
  declineSelectedMessageRequest,
} from './messaging-actions';
import { confirmedRequestDestination } from './confirmed-request-destination';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const requestId = '0191bedb-95c0-7000-8000-000000000017';
const conversationId = '0191bedb-95c0-7000-8000-000000000018';
const unrelatedId = '0191bedb-95c0-7000-8000-000000000019';
const receipt = {
  id: conversationId,
  type: 'DIRECT',
  request: { requestId, state: 'ACCEPTED', incoming: true },
};
const path = `/api/v1/message-requests/${requestId}/accept`;
const acceptOptions = { method: 'POST', expectedStatus: 200, noRetry: true, rejectRedirect: true };
const destination = `/messages/${conversationId}`;
const unconfirmed = { ok: false, code: 'ACCEPTANCE_UNCONFIRMED' };

beforeEach(() => {
  vi.resetAllMocks();
});

describe('accept and reply navigation', () => {
  it('returns an exact receipt without redirecting or refreshing the row', async () => {
    let confirm!: (value: unknown) => void;
    vi.mocked(api).mockReturnValueOnce(
      new Promise((resolve) => {
        confirm = resolve;
      }),
    );
    const pending = acceptMessageRequest(requestId, conversationId);
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
    confirm(receipt);

    await expect(pending).resolves.toEqual({ ok: true, conversationId });
    expect(api).toHaveBeenCalledExactlyOnceWith(path, acceptOptions);
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });

  it('builds a local document URL only for the exact successful conversation receipt', () => {
    expect(confirmedRequestDestination({ ok: true, conversationId }, conversationId)).toBe(
      destination,
    );
    expect(
      confirmedRequestDestination({ ok: true, conversationId: unrelatedId }, conversationId),
    ).toBeNull();
    expect(confirmedRequestDestination({ ok: false, conversationId }, conversationId)).toBeNull();
    expect(confirmedRequestDestination({ ok: true }, conversationId)).toBeNull();
    const offsite = { ok: true, conversationId: '//example.invalid' };
    expect(confirmedRequestDestination(offsite, conversationId)).toBeNull();
  });

  it.each([
    { ...receipt, id: unrelatedId },
    { ...receipt, id: null },
    { ...receipt, type: 'GROUP' },
    { ...receipt, request: null },
    { ...receipt, request: { ...receipt.request, requestId: unrelatedId } },
    { ...receipt, request: { ...receipt.request, state: 'PENDING' } },
    { ...receipt, request: { ...receipt.request, state: 'DECLINED' } },
    { ...receipt, request: { ...receipt.request, incoming: false } },
    null,
    undefined,
  ])(
    'does not navigate or invalidate the queue from an unconfirmed response (%j)',
    async (value) => {
      vi.mocked(api).mockResolvedValueOnce(value);
      await expect(acceptMessageRequest(requestId, conversationId)).resolves.toEqual(unconfirmed);
      expect(api).toHaveBeenCalledExactlyOnceWith(path, acceptOptions);
      expect(redirect).not.toHaveBeenCalled();
      expect(revalidatePath).not.toHaveBeenCalled();
    },
  );

  it('does not issue a write with invalid request or conversation input', async () => {
    await expect(acceptMessageRequest('unknown', conversationId)).resolves.toEqual(unconfirmed);
    await expect(acceptMessageRequest(requestId, 'unknown')).resolves.toEqual(unconfirmed);
    expect(api).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('keeps the native not-found boundary and attempts no fallback', async () => {
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(404, { error: { code: 'NOT_FOUND', message: 'Not found.' } }, 'fallback'),
    );
    await expect(acceptMessageRequest(requestId, conversationId)).resolves.toEqual({
      ok: false,
      code: 'NOT_FOUND',
      error: 'Not found.',
    });
    expect(api).toHaveBeenCalledTimes(1);
    expect(redirect).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('reports an unconfirmed transport failure without resending or navigating', async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error('connection ended without a response'));
    await expect(acceptMessageRequest(requestId, conversationId)).resolves.toEqual(unconfirmed);
    expect(api).toHaveBeenCalledExactlyOnceWith(path, acceptOptions);
    expect(redirect).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('keeps permanent decline receipt-only, separate and without competing Flight invalidation or redirect', async () => {
    vi.mocked(api).mockResolvedValueOnce(undefined);
    await expect(declineMessageRequest(requestId)).resolves.toEqual({ ok: true });
    expect(api).toHaveBeenCalledExactlyOnceWith(`/api/v1/message-requests/${requestId}/decline`, {
      method: 'POST',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    expect(redirect).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

it.each([200, 202, 408, 409, 503])(
  'does not replay or confirm ambiguous native decline HTTP %s',
  async (status) => {
    vi.mocked(api).mockRejectedValueOnce(new ApiError(status, undefined, 'Unconfirmed'));
    expect(await declineMessageRequest(requestId)).toEqual({
      ok: false,
      code: 'DECLINE_UNCONFIRMED',
    });
    expect(api).toHaveBeenCalledTimes(1);
    expect(redirect).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);

it('preserves a native denial and rejects an invalid request ID without any write', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(404, { error: { code: 'NOT_FOUND', message: 'Not found.' } }, ''),
  );
  expect(await declineMessageRequest(requestId)).toEqual({
    ok: false,
    code: 'NOT_FOUND',
    error: 'Not found.',
  });
  expect(await declineMessageRequest('invalid')).toEqual({
    ok: false,
    code: 'DECLINE_UNCONFIRMED',
  });
  expect(api).toHaveBeenCalledTimes(1);
});

it.each([201, 202, 204, 408, 409, 503])(
  'an unconfirmed or conflicting accept HTTP %i never becomes a success or replay',
  async (status) => {
    vi.mocked(api).mockRejectedValueOnce(new ApiError(status, undefined, 'Could not confirm'));
    await expect(acceptMessageRequest(requestId, conversationId)).resolves.toEqual(unconfirmed);
    expect(api).toHaveBeenCalledExactlyOnceWith(path, acceptOptions);
    expect(redirect).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);
it('same accepted decision can acknowledge the exact current owned receipt; an opposite conflict never does', async () => {
  vi.mocked(api).mockResolvedValueOnce(receipt).mockResolvedValueOnce(receipt);
  await expect(acceptMessageRequest(requestId, conversationId)).resolves.toEqual({
    ok: true,
    conversationId,
  });
  await expect(acceptMessageRequest(requestId, conversationId)).resolves.toEqual({
    ok: true,
    conversationId,
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    [path, acceptOptions],
    [path, acceptOptions],
  ]);
  vi.mocked(api)
    .mockReset()
    .mockRejectedValueOnce(
      new ApiError(
        409,
        { error: { code: 'CONFLICT', message: 'Conflicting decision' } },
        'Conflict',
      ),
    );
  await expect(declineMessageRequest(requestId)).resolves.toEqual({
    ok: false,
    code: 'DECLINE_UNCONFIRMED',
  });
  expect(api).toHaveBeenCalledTimes(1);
});

const selectedOwner = '55555555-5555-4555-8555-555555555555';
it('selected decline verifies exact current owner then sends only one exact native 204 action', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: selectedOwner }).mockResolvedValueOnce(undefined);
  await expect(declineSelectedMessageRequest(requestId, selectedOwner)).resolves.toEqual({
    ok: true,
  });
  expect(api).toHaveBeenCalledTimes(2);
  expect(vi.mocked(api).mock.calls[0]).toEqual(['/api/v1/users/me']);
  expect(vi.mocked(api).mock.calls[1]).toEqual([
    `/api/v1/message-requests/${requestId}/decline`,
    { method: 'POST', expectedStatus: 204, noRetry: true, rejectRedirect: true },
  ]);
  expect(revalidatePath).not.toHaveBeenCalled();
  expect(redirect).not.toHaveBeenCalled();
});
it('selected decline refuses invalid selection or changed/unavailable owner without native mutation', async () => {
  await expect(declineSelectedMessageRequest('bad-id', selectedOwner)).resolves.toEqual({
    ok: false,
    code: 'DECLINE_UNCONFIRMED',
  });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ userId: '66666666-6666-4666-8666-666666666666' });
  await expect(declineSelectedMessageRequest(requestId, selectedOwner)).resolves.toEqual({
    ok: false,
    code: 'DRAFT_SCOPE_CHANGED',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me');
  vi.clearAllMocks();
  vi.mocked(api).mockRejectedValueOnce(new Error('Synthetic owner unavailable'));
  await expect(declineSelectedMessageRequest(requestId, selectedOwner)).resolves.toEqual({
    ok: false,
    code: 'DRAFT_SCOPE_UNAVAILABLE',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me');
});
it.each([200, 409, 503])(
  'selected decline native %i uncertainty produces one attempt only',
  async (status) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: selectedOwner })
      .mockRejectedValueOnce(new ApiError(status, undefined, 'Synthetic unconfirmed'));
    await expect(declineSelectedMessageRequest(requestId, selectedOwner)).resolves.toEqual({
      ok: false,
      code: 'DECLINE_UNCONFIRMED',
    });
    expect(api).toHaveBeenCalledTimes(2);
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  },
);
