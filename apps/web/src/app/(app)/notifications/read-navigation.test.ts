import { expect, it, vi } from 'vitest';
import { freshNotificationDocument } from './read-navigation';
const origin = 'https://fixture.invalid';
const href = '/notifications?tab=security&cursor=opaque_cursor#notification-description-owned-id';
const fallback =
  '/notifications?tab=security&cursor=opaque_cursor&readError=1#notification-description-owned-id';
function fixture() {
  const order: string[] = [];
  const state = { fixture: true };
  const browser = {
    location: {
      origin,
      reload: vi.fn(() => {
        order.push('reload');
      }),
    },
    history: {
      state,
      replaceState: vi.fn(() => {
        order.push('replace');
      }),
    },
  };
  return { browser, order, state };
}
it('replaces exact current cursor/hash then reloads document in that order', () => {
  const { browser, order, state } = fixture();
  freshNotificationDocument(browser, href, fallback);
  expect(browser.history.replaceState).toHaveBeenCalledExactlyOnceWith(state, '', origin + href);
  expect(browser.location.reload).toHaveBeenCalledOnce();
  expect(order).toEqual(['replace', 'reload']);
});
it.each(['https://wrong.invalid/notifications', '/settings', 'javascript:alert(1)'])(
  'untrusted receipt destination cannot navigate outside own tray',
  (value) => {
    const { browser, state } = fixture();
    freshNotificationDocument(browser, value, fallback);
    expect(browser.history.replaceState).toHaveBeenCalledExactlyOnceWith(
      state,
      '',
      origin + fallback,
    );
  },
);
