import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { ApiError, api } from '@/lib/api';
import { createAnnouncement, type AnnouncementInput } from './actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const announcementId = '00000000-0000-4000-8000-000000000001';
const input: AnnouncementInput = {
  title: 'Synthetic scheduled notice',
  body: 'An admin-only test.',
  severity: 'INFO',
  platforms: ['admin'],
  countries: [],
  locales: [],
  startsAt: '',
  endsAt: '',
  dismissible: true,
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe('announcement creation receipts', () => {
  it('returns local validation as definitely unsent and does not call the API', async () => {
    const result = await createAnnouncement({ ...input, title: '' });
    expect(result.kind).toBe('not_created');
    if (result.kind !== 'not_created') throw new Error('Expected a definite refusal');
    expect(typeof result.feedback.fieldErrors?.title).toBe('string');
    expect(api).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('keeps the native field error for a definitely refused create', async () => {
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(
        400,
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Rejected',
            details: [{ field: 'endsAt', code: 'BEFORE_START', message: 'The end is too early.' }],
          },
        },
        'Rejected',
      ),
    );
    expect(await createAnnouncement(input)).toMatchObject({
      kind: 'not_created',
      feedback: { fieldErrors: { endsAt: 'The end is too early.' } },
    });
    expect(api).toHaveBeenCalledTimes(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    { status: 401, code: 'UNAUTHENTICATED' },
    { status: 401, code: 'SESSION_REVOKED' },
    { status: 403, code: 'FORBIDDEN' },
    { status: 403, code: 'MFA_REQUIRED' },
  ])('classifies the exact $status $code refusal without retrying', async ({ status, code }) => {
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(status, { error: { code, message: 'Rejected' } }, 'Rejected'),
    );
    const result = await createAnnouncement(input);
    expect(result.kind).toBe('not_created');
    if (result.kind !== 'not_created') throw new Error('Expected a definite refusal');
    expect(typeof result.feedback.error).toBe('string');
    expect(api).toHaveBeenCalledTimes(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    new TypeError('Rejected'),
    new ApiError(503, { error: { code: 'FORBIDDEN', message: 'Rejected' } }, 'Rejected'),
    new ApiError(403, undefined, 'Rejected'),
    new ApiError(401, { error: { code: 'FORBIDDEN', message: 'Rejected' } }, 'Rejected'),
    new ApiError(400, { error: { code: 'VALIDATION_FAILED', message: 'Rejected' } }, 'Rejected'),
  ])('returns uncertain failures without repeating the request: %s', async (error) => {
    vi.mocked(api).mockRejectedValueOnce(error);
    expect(await createAnnouncement(input)).toEqual({ kind: 'unconfirmed' });
    expect(api).toHaveBeenCalledTimes(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each([undefined, { id: '//example.invalid', title: input.title, status: 'SCHEDULED' }])(
    'returns an unconfirmed result for an unusable response: %s',
    async (receipt) => {
      vi.mocked(api).mockResolvedValueOnce(receipt);
      expect(await createAnnouncement(input)).toEqual({ kind: 'unconfirmed' });
      expect(api).toHaveBeenCalledTimes(1);
      expect(revalidatePath).not.toHaveBeenCalled();
    },
  );

  it('returns only the confirmed canonical identifier after one successful POST', async () => {
    vi.mocked(api).mockResolvedValueOnce({
      id: announcementId,
      title: input.title,
      status: 'SCHEDULED',
    });
    expect(await createAnnouncement(input)).toEqual({
      kind: 'created',
      announcementId,
      feedback: {
        success: 'Scheduled “Synthetic scheduled notice”. It goes live at the start time.',
      },
    });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/admin/announcements',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(api).toHaveBeenCalledTimes(1);
    expect(revalidatePath).toHaveBeenCalledOnce();
    expect(revalidatePath).toHaveBeenCalledWith('/announcements');
  });
});
