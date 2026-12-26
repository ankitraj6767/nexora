'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import { usePathname } from 'next/navigation';
import {
  PENDING_EVENTS_COOKIE,
  readScopedPendingEvents,
  type AnalyticsEventName,
  type AnalyticsEventProperties,
  type ConsentState,
} from '@/lib/analytics/catalogue';
import { AnalyticsQueue } from '@/lib/analytics/queue';
import { AnalyticsConsentFloor, ANALYTICS_PRIVACY_CHANNEL } from '@/lib/analytics/consent-floor';

interface AnalyticsValue {
  track: <N extends AnalyticsEventName>(name: N, properties: AnalyticsEventProperties[N]) => void;
  /** The in-app path before the current one, or null on a direct load. Only ever mapped to a coarse source. */
  previousPath: () => string | null;
  /** Deliberate local opt-out, not a server receipt or a grant. */
  withdrawAnalytics: () => void;
}

const NOOP: AnalyticsValue = {
  track: () => undefined,
  previousPath: () => null,
  withdrawAnalytics: () => undefined,
};

const AnalyticsContext = createContext<AnalyticsValue>(NOOP);

/** The analytics handle. Safe anywhere: outside the provider, and during server rendering, it does nothing. */
export function useAnalytics(): AnalyticsValue {
  return useContext(AnalyticsContext);
}

/** Reads and deletes the events a Server Action queued (`lib/analytics/pending.ts`). */
function takePendingEvents(scope: string | null): {
  name: AnalyticsEventName;
  properties: Record<string, unknown>;
  at: number;
}[] {
  const prefix = `${PENDING_EVENTS_COOKIE}=`;
  const raw = document.cookie
    .split('; ')
    .find((part) => part.startsWith(prefix))
    ?.slice(prefix.length);
  if (!raw) {
    return [];
  }
  document.cookie = `${PENDING_EVENTS_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax`;
  try {
    return readScopedPendingEvents(decodeURIComponent(raw), scope, Date.now());
  } catch {
    return [];
  }
}

/**
 * Mounts the browser analytics queue for the whole app.
 *
 * In the root layout, so the registration and sign-in pages have it too: `registration_started` and
 * `login_completed` are strictly-necessary events that happen before or at the moment a session exists. The
 * consent reading comes from the server render (`lib/analytics/consent.ts`) and follows it — a layout
 * revalidation after the privacy screen changes it reconfigures the queue, and a withdrawal empties it.
 */
export function AnalyticsProvider({
  consent,
  minor,
  signedIn,
  scope,
  appVersion,
  locale,
  children,
}: {
  consent: ConsentState;
  minor: boolean;
  signedIn: boolean;
  scope: string | null;
  appVersion: string;
  locale: string;
  children: React.ReactNode;
}) {
  const queue = useRef<AnalyticsQueue | null>(null);
  const pathname = usePathname();
  const settings = useRef({ consent, minor, signedIn, scope, appVersion, locale });
  const floor = useRef(new AnalyticsConsentFloor());
  const channel = useRef<BroadcastChannel | null>(null);
  settings.current = { consent, minor, signedIn, scope, appVersion, locale };
  const effective = useCallback(() => floor.current.effective(settings.current), []);
  // Updated during render, not in an effect: a page's own effects run before this provider's, and a page that
  // asks "where did the viewer come from" on mount must see this navigation, not the one before it.
  const paths = useRef<{ current: string | null; previous: string | null }>({
    current: null,
    previous: null,
  });
  if (paths.current.current !== pathname) {
    paths.current = { previous: paths.current.current, current: pathname };
  }

  /**
   * The queue, created on first use. A child's mount effect runs before this provider's, so the first `track`
   * of a page load can arrive before any effect here has run; creating lazily means it is not lost.
   */
  const ensure = useCallback((): AnalyticsQueue => {
    if (!queue.current) {
      queue.current = new AnalyticsQueue(effective());
      // Once per tab: a new tab is the browser's cold start. `startupMs` is time from navigation start to the
      // queue existing, which is to say to hydration.
      let opened = false;
      try {
        opened = window.sessionStorage.getItem('nx_app_opened') === '1';
        window.sessionStorage.setItem('nx_app_opened', '1');
      } catch {
        opened = false;
      }
      if (!opened) {
        queue.current.track('app_opened', {
          coldStart: true,
          startupMs: Math.round(performance.now()),
        });
      }
    }
    return queue.current;
  }, [effective]);

  useEffect(() => {
    const current = ensure();
    current.configure(effective());
    for (const pending of takePendingEvents(scope)) {
      // The pending cookie is validated by name; its values are the enumerations the action wrote.
      current.track(
        pending.name,
        pending.properties as unknown as AnalyticsEventProperties[typeof pending.name],
        pending.at,
      );
    }
  }, [ensure, effective, consent, minor, signedIn, scope, appVersion, locale, pathname]);

  useEffect(() => {
    const hide = () => {
      queue.current?.configure(effective());
      queue.current?.flushOnHide();
    };
    const visibility = () => {
      if (document.visibilityState === 'hidden') {
        hide();
      }
    };
    window.addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', visibility);
      queue.current?.dispose();
      queue.current = null;
    };
  }, [effective]);

  useEffect(() => {
    // Same-origin, in-memory signal only. No new persistent identifier or event payload.
    if (typeof BroadcastChannel !== 'function') return;
    let instance: BroadcastChannel;
    try {
      instance = new BroadcastChannel(ANALYTICS_PRIVACY_CHANNEL);
    } catch {
      return;
    }
    channel.current = instance;
    const receive = (event: MessageEvent<unknown>) => {
      if (floor.current.receive(event.data, settings.current))
        queue.current?.configure(effective());
    };
    instance.addEventListener('message', receive);
    return () => {
      if (channel.current === instance) channel.current = null;
      instance.removeEventListener('message', receive);
      instance.close();
    };
  }, [effective]);

  const withdrawAnalytics = useCallback(() => {
    const message = floor.current.withdraw(settings.current);
    if (!message) return;
    queue.current?.configure(effective());
    try {
      channel.current?.postMessage(message);
    } catch {
      /* Same-document floor remains applied. */
    }
  }, [effective]);

  const track = useCallback(
    <N extends AnalyticsEventName>(name: N, properties: AnalyticsEventProperties[N]) => {
      // Configured first: a page's effect can run in the same commit as a new consent reading, before the
      // provider's own effect has applied it, and must be judged against the new one.
      const current = ensure();
      current.configure(effective());
      current.track(name, properties);
    },
    [ensure, effective],
  );
  const previousPath = useCallback(() => paths.current.previous, []);
  const value = useMemo(
    () => ({ track, previousPath, withdrawAnalytics }),
    [track, previousPath, withdrawAnalytics],
  );

  return <AnalyticsContext.Provider value={value}>{children}</AnalyticsContext.Provider>;
}
