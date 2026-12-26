import { describe, expect, it, vi } from 'vitest';
import {
  isConfirmedInviteRejection,
  isExactInviteReceipt,
  isExactInviteCounts,
  settleEventInvite,
} from './event-invite-settlement';

const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';
const unrelated = '33333333-3333-4333-8333-333333333333';
const both = [first, second];

describe('event invite receipt settlement', () => {
  it('confirms exactly the returned recipients plus explicitly skipped items', async () => {
    expect(isExactInviteReceipt({ invited: [second], skipped: 1 }, both)).toBe(true);
    const receipt = { sent: 1, skipped: 1 };
    const send = vi.fn().mockResolvedValue({ ok: true, receipt });
    expect(await settleEventInvite(send, both)).toEqual({ kind: 'confirmed', sent: 1, skipped: 1 });
    expect(send).toHaveBeenCalledExactlyOnceWith(both);
    expect(send.mock.calls[0]?.[0]).not.toBe(both);
  });

  it('accepts all skipped without claiming an invite was sent', async () => {
    expect(isExactInviteReceipt({ invited: [], skipped: 2 }, both)).toBe(true);
    const receipt = { sent: 0, skipped: 2 };
    const send = vi.fn().mockResolvedValue({ ok: true, receipt });
    expect(await settleEventInvite(send, both)).toEqual({ kind: 'confirmed', sent: 0, skipped: 2 });
  });

  it.each([
    { invited: [unrelated], skipped: 1 },
    { invited: [first, first], skipped: 0 },
    { invited: [first], skipped: 0 },
    { invited: both, skipped: 1 },
    { invited: [first], skipped: '1' },
    { invited: [first], skipped: 0.5 },
    { invited: [first], skipped: -1 },
    { invited: [], skipped: Number.MAX_SAFE_INTEGER + 1 },
    { invited: [null], skipped: 1 },
    null,
    undefined,
  ])('keeps an unreadable or inconsistent success unconfirmed: %j', async (receipt) => {
    const send = vi.fn().mockResolvedValue({ ok: true, receipt });
    expect(isExactInviteReceipt(receipt, both)).toBe(false);
    expect(await settleEventInvite(send, both)).toEqual({ kind: 'unconfirmed' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    { sent: 1, skipped: 0 },
    { sent: 2, skipped: 1 },
    { sent: -1, skipped: 3 },
    { sent: 1.5, skipped: 0.5 },
    { sent: 1, skipped: '1' },
    { sent: 1, skipped: 1, invited: [first] },
    { invited: [first], skipped: 1 },
    null,
    undefined,
  ])(
    'client counts conserve exact requested size and never accepts raw native IDs: %j',
    async (receipt) => {
      expect(isExactInviteCounts(receipt, both.length)).toBe(false);
      const send = vi.fn().mockResolvedValue({ ok: true, receipt });
      expect(await settleEventInvite(send, both)).toEqual({ kind: 'unconfirmed' });
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it('does not attempt a write for an empty or duplicate selection', async () => {
    const send = vi.fn();
    for (const ids of [[], [first, first]]) {
      expect(await settleEventInvite(send, ids)).toEqual({ kind: 'rejected' });
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps transport loss and explicit uncertainty unconfirmed', async () => {
    const unknown = { ok: true, unconfirmed: true, receipt: { sent: 2, skipped: 0 } };
    const send = vi.fn();
    send.mockRejectedValueOnce(new Error('transport lost')).mockResolvedValueOnce(unknown);
    expect(await settleEventInvite(send, both)).toEqual({ kind: 'unconfirmed' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(await settleEventInvite(send, both)).toEqual({ kind: 'unconfirmed' });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('preserves definitive rejection and checks exact status/code pairs', async () => {
    const send = vi.fn().mockResolvedValue({ ok: false, error: 'Choose a valid person.' });
    const rejected = { kind: 'rejected', error: 'Choose a valid person.' };
    expect(await settleEventInvite(send, both)).toEqual(rejected);
    expect(isConfirmedInviteRejection(403, 'FORBIDDEN')).toBe(true);
    expect(isConfirmedInviteRejection(404, 'EVENT_NOT_FOUND')).toBe(true);
    expect(isConfirmedInviteRejection(422, 'VALIDATION_FAILED')).toBe(true);
    for (const [status, code] of [
      [403, 'UNKNOWN'],
      [502, 'FORBIDDEN'],
      [429, 'VALIDATION_FAILED'],
    ] as const) {
      expect(isConfirmedInviteRejection(status, code)).toBe(false);
    }
  });
});
