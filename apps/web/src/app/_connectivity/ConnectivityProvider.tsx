'use client';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

/**
 * Whether this tab can reach the site, for the offline banner and for actions that should say "you're offline"
 * before they are pressed rather than after (brief §45, web equivalent).
 *
 * <h2>Two signals</h2>
 * `navigator.onLine` and its `online`/`offline` events are immediate but only mean "the device has a network
 * interface up" — a captive portal, a dead Wi-Fi uplink or a server outage all read as online. So a light probe
 * (`GET /api/health`, bodiless, never cached) confirms reachability when the browser *thinks* it is online:
 * when it comes back online, when the tab becomes visible again, and — only while the last probe failed — every
 * {@link RETRY_MS} until it succeeds. There is no timer while things are fine.
 *
 * `online` is the conjunction, which is what an action cares about. `browserOnline` and `reachable` are exposed
 * separately so the banner can say which one it is.
 *
 * <h2>Outside the provider</h2>
 * {@link useConnectivity} still works — on `navigator.onLine` alone — so a component shared with the public shell
 * (where there is no provider) does not need to know which shell it is in.
 */
export interface Connectivity {
  /** The device is online *and* the last probe (if any) reached the site. */
  online: boolean;
  browserOnline: boolean;
  reachable: boolean;
  /** A probe is in flight. */
  checking: boolean;
  /** Probes now. A no-op while the browser reports no network. */
  check: () => void;
}

/** How long a probe may take before it counts as a failure. */
const PROBE_TIMEOUT_MS = 5000;
/** How often to re-probe while the last one failed. */
const RETRY_MS = 15000;

const Context = createContext<Connectivity | null>(null);

function subscribe(callback: () => void): () => void {
  window.addEventListener('online', callback);
  window.addEventListener('offline', callback);
  return () => {
    window.removeEventListener('online', callback);
    window.removeEventListener('offline', callback);
  };
}

/** `navigator.onLine`, live. The server snapshot is `true`: a server render has no way to know, and optimism
 * there avoids a flash of the offline banner on every page load. */
function useBrowserOnline(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => navigator.onLine,
    () => true,
  );
}

export function ConnectivityProvider({ children }: { children: React.ReactNode }) {
  const browserOnline = useBrowserOnline();
  const [reachable, setReachable] = useState(true);
  const [checking, setChecking] = useState(false);
  const inFlight = useRef<AbortController | null>(null);

  const check = useCallback(() => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return;
    }
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const timer = window.setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    setChecking(true);
    fetch('/api/health', {
      cache: 'no-store',
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then((response) => {
        if (inFlight.current === controller) {
          setReachable(response.ok);
        }
      })
      .catch(() => {
        // Superseded by a newer probe: that one decides. Otherwise a timeout or a network error is a failure.
        if (inFlight.current === controller) {
          setReachable(false);
        }
      })
      .finally(() => {
        window.clearTimeout(timer);
        if (inFlight.current === controller) {
          inFlight.current = null;
          setChecking(false);
        }
      });
  }, []);

  // Coming back online is exactly when the interface says yes and the network may still say no. Only the
  // transition probes: a page that loaded has just proved the site reachable.
  const wasOnline = useRef(browserOnline);
  useEffect(() => {
    if (browserOnline && !wasOnline.current) {
      check();
    }
    wasOnline.current = browserOnline;
  }, [browserOnline, check]);

  // A tab that was in the background may have missed the transition entirely.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        check();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [check]);

  // Re-probe only while unreachable; a healthy tab sends nothing.
  useEffect(() => {
    if (!browserOnline || reachable) {
      return;
    }
    const timer = window.setInterval(check, RETRY_MS);
    return () => window.clearInterval(timer);
  }, [browserOnline, reachable, check]);

  useEffect(() => () => inFlight.current?.abort(), []);

  const value = useMemo<Connectivity>(
    () => ({
      online: browserOnline && reachable,
      browserOnline,
      reachable,
      checking,
      check,
    }),
    [browserOnline, reachable, checking, check],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

function noop() {
  // Nothing to probe with outside the provider.
}

export function useConnectivity(): Connectivity {
  const context = useContext(Context);
  const browserOnline = useBrowserOnline();
  return (
    context ?? {
      online: browserOnline,
      browserOnline,
      reachable: true,
      checking: false,
      check: noop,
    }
  );
}
