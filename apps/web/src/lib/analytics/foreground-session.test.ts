import { expect, it, vi } from 'vitest';
import { ForegroundSession, FOREGROUND_IDLE_MS } from './foreground-session';
function fixture() {
  let n = 0;
  const begin = vi.fn(() => ({ scope: 'owner-a', id: String(++n) }));
  const finish = vi.fn();
  const abandon = vi.fn();
  return { timer: new ForegroundSession(begin, finish, abandon), begin, finish, abandon };
}
it('counts only visible focused time and visible route transitions, ends once despite repeated pagehide', () => {
  const { timer, begin, finish } = fixture();
  timer.sync('a', true, 100, true);
  timer.navigation();
  timer.sync('a', false, 600, false);
  timer.navigation();
  timer.sync('a', true, 1100, true);
  timer.sync('a', false, 1400, false);
  timer.pagehide('a', 1450);
  timer.pagehide('a', 1500);
  expect(begin).toHaveBeenCalledTimes(1);
  expect(finish).toHaveBeenCalledExactlyOnceWith({ scope: 'owner-a', id: '1' }, 800, 2);
});
it('idle cutoff measures only through deadline, late timer cannot start another session without activity', () => {
  const { timer, begin, finish } = fixture();
  timer.sync('a', true, 0, true);
  timer.sync('a', true, FOREGROUND_IDLE_MS + 137, false);
  expect(finish).toHaveBeenCalledExactlyOnceWith(
    { scope: 'owner-a', id: '1' },
    FOREGROUND_IDLE_MS,
    1,
  );
  expect(begin).toHaveBeenCalledTimes(1);
  timer.sync('a', true, FOREGROUND_IDLE_MS + 150, true);
  expect(begin).toHaveBeenCalledTimes(2);
  timer.pagehide('a', FOREGROUND_IDLE_MS + 250);
  expect(finish).toHaveBeenNthCalledWith(2, { scope: 'owner-a', id: '2' }, 100, 1);
});
it('scope or consent loss discards old measurement, never attributes it to next scope', () => {
  const { timer, begin, finish, abandon } = fixture();
  timer.sync(null, true, 0, true);
  expect(begin).not.toHaveBeenCalled();
  timer.sync('a', true, 10, true);
  timer.sync(null, true, 1000, false);
  expect(abandon).toHaveBeenCalledExactlyOnceWith({ scope: 'owner-a', id: '1' });
  timer.sync('b', true, 1100, true);
  timer.pagehide('a', 1400);
  expect(finish).not.toHaveBeenCalled();
  expect(abandon).toHaveBeenCalledTimes(2);
});
it('invalid, backward, zero and overlong intervals are abandoned instead of fabricating duration', () => {
  const { timer, finish, abandon } = fixture();
  timer.sync('a', true, 0, true);
  timer.pagehide('a', 0);
  timer.sync('a', true, 1, true);
  timer.sync('a', true, 0, false);
  timer.sync('a', true, 10, true);
  for (let i = 1; i <= 25; i++) timer.sync('a', true, 10 + i * (FOREGROUND_IDLE_MS - 1), true);
  timer.pagehide('a', 10 + 25 * (FOREGROUND_IDLE_MS - 1));
  expect(finish).not.toHaveBeenCalled();
  expect(abandon).toHaveBeenCalledTimes(3);
});
