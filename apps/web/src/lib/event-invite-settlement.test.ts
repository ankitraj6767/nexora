import { describe, expect, it, vi } from 'vitest';
import { isConfirmedInviteRejection, isExactInviteReceipt, settleEventInvite } from './event-invite-settlement';

const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';
const unrelated = '33333333-3333-4333-8333-333333333333';
const both = [first, second];

describe('event invite receipt settlement', () => {
  it('confirms exactly the returned recipients plus explicitly skipped items', async () => {
    const send = vi.fn().mockResolvedValue({ ok: true, receipt: { invited: [second], skipped: 1 } });
    expect(await settleEventInvite(send, both)).toEqual({ kind: 'confirmed', sent: 1, skipped: 1 });
    expect(send).toHaveBeenCalledExactlyOnceWith(both);
    expect(send.mock.calls[0][0]).not.toBe(both);
  });

  it('accepts all skipped without claiming an invite was sent', async () => {
    expect(await settleEventInvite(async () => ({ ok: true, receipt: { invited: [], skipped: 2 } }), both))
      .toEqual({ kind: 'confirmed', sent: 0, skipped: 2 });
  });

  it.each([
    { invited: [unrelated], skipped: 1 }, { invited: [first, first], skipped: 0 },
    { invited: [first], skipped: 0 }, { invited: both, skipped: 1 },
    { invited: [first], skipped: '1' }, { invited: [first], skipped: 0.5 },
    { invited: [first], skipped: -1 }, { invited: [], skipped: Number.MAX_SAFE_INTEGER + 1 },
    { invited: [null], skipped: 1 }, null, undefined,
  ])('keeps an unreadable or inconsistent success unconfirmed: %j', async (receipt) => {
    const send = vi.fn().mockResolvedValue({ ok: true, receipt });
    expect(isExactInviteReceipt(receipt, both)).toBe(false);
    expect(await settleEventInvite(send, both)).toEqual({ kind: 'unconfirmed' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not attempt a write for an empty or duplicate selection', async () => {
    const send = vi.fn();
    for (const ids of [[], [first, first]]) {
      expect(await settleEventInvite(send, ids)).toEqual({ kind: 'rejected' });
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('does not resend on transport loss or report a separately flagged unknown as success', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error('transport lost')).mockResolvedValueOnce({
      ok: true, unconfirmed: true, receipt: { invited: both, skipped: 0 },
    });
    expect(await settleEventInvite(send, both)).toEqual({ kind: 'unconfirmed' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(await settleEventInvite(send, both)).toEqual({ kind: 'unconfirmed' });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('preserves a definitive server rejection and only recognizes the known status/code combinations', async () => {
    const send = vi.fn().mockResolvedValue({ ok: false, error: 'Choose a valid person.' });
    expect(await settleEventInvite(send, both)).toEqual({ kind: 'rejected', error: 'Choose a valid person.' });
    expect(isConfirmedInviteRejection(403, 'FORBIDDEN')).toBe(true);
    expect(isConfirmedInviteRejection(404, 'EVENT_NOT_FOUND')).toBe(true);
    expect(isConfirmedInviteRejection(422, 'VALIDATION_FAILED')).toBe(true);
    for (const [status, code] of [[403, 'UNKNOWN'], [502, 'FORBIDDEN'], [429, 'VALIDATION_FAILED']] as const) {
      expect(isConfirmedInviteRejection(status, code)).toBe(false);
    }
  });
});
