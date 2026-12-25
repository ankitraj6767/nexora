type BrowserNavigation = {
  location: { origin: string; reload: () => void };
  history: { state: unknown; replaceState: (state: unknown, unused: string, url: string) => void };
};

/** Replace the same authorized tray URL, retaining its opaque cursor/hash, then actually reload.
 * Merely assigning a same-path #fragment changes the address but does not reread the marked row. */
export function freshNotificationDocument(
  browser: BrowserNavigation,
  href: string,
  fallback: string,
) {
  const origin = browser.location.origin;
  const allowed = (value: string): URL | null => {
    try {
      const url = new URL(value, origin);
      return url.origin === origin && url.pathname === '/notifications' ? url : null;
    } catch {
      return null;
    }
  };
  const target = allowed(href) ?? allowed(fallback) ?? new URL('/notifications', origin);
  browser.history.replaceState(browser.history.state, '', target.href);
  browser.location.reload();
}
