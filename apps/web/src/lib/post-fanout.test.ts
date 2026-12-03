import { describe, expect, it, vi } from 'vitest';
import { observePostFanout } from './post-fanout';

describe('post fan-out observation', () => {
  it('stops at the exact successful read', async () => {
    const read = vi
      .fn<(signal: AbortSignal) => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    await expect(observePostFanout(read, { interval: 1, attempts: 8 })).resolves.toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[0]?.[0]).toBe(read.mock.calls[1]?.[0]);
  });

  it('treats a failed read as an observation failure and respects the attempt limit', async () => {
    const read = vi
      .fn<(signal: AbortSignal) => Promise<boolean>>()
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValue(false);
    await expect(observePostFanout(read, { interval: 1, attempts: 3 })).resolves.toBe(false);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('aborts a stalled feed read and finishes without starting another', async () => {
    const read = vi.fn(
      (signal: AbortSignal) =>
        new Promise<boolean>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('Observation aborted')), {
            once: true,
          });
        }),
    );
    // AbortSignal.timeout has an unreferenced timer. Keep the process alive for its real deadline,
    // while protecting the test against a regression that drops the signal entirely.
    let guard: ReturnType<typeof setTimeout> | undefined;
    try {
      const failIfStillWaiting = new Promise<never>((_resolve, reject) => {
        guard = setTimeout(() => reject(new Error('Observation never finished')), 1_000);
      });
      await expect(
        Promise.race([
          observePostFanout(read, { interval: 1, attempts: 8, budget: 30 }),
          failIfStillWaiting,
        ]),
      ).resolves.toBe(false);
      expect(read).toHaveBeenCalledTimes(1);
      expect(read.mock.calls[0]?.[0].aborted).toBe(true);
    } finally {
      clearTimeout(guard);
    }
  });
});
