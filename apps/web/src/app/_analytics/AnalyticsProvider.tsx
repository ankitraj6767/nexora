'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import { usePathname } from 'next/navigation';
import {
  PENDING_EVENTS_COOKIE,
  isEventName,
  type AnalyticsEventName,
  type AnalyticsEventProperties,
  type ConsentState,
} from '@/lib/analytics/catalogue';
import { AnalyticsQueue } from '@/lib/analytics/queue';

interface AnalyticsValue {
  track: <N extends AnalyticsEventName>(name: N, properties: AnalyticsEventProperties[N]) => void;
  /** The in-app path before the current one, or null on a direct load. Only ever mapped to a coarse source. */
  previousPath: () => string | null;
}

const NOOP: AnalyticsValue = { track: () => undefined, previousPath: () => null };

const AnalyticsContext = createContext<AnalyticsValue>(NOOP);

/** The analytics handle. Safe anywhere: outside the provider, and during server rendering, it does nothing. */
export function useAnalytics(): AnalyticsValue {
  return useContext(AnalyticsContext);
}

/** Reads and deletes the events a Server Action queued (`lib/analytics/pending.ts`). */
function takePendingEvents(): {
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
    const parsed: unknown = JSON.parse(decodeURIComponent(raw));
    if (!Array.isArray(parsed)) {
      return [];
    }
    const now = Date.now();
    return parsed.flatMap((entry: unknown) => {
      if (typeof entry !== 'object' || entry === null) {
        return [];
      }
      const { name, properties, at } = entry as Record<string, unknown>;
      if (!isEventName(name) || typeof properties !== 'object' || properties === null) {
        return [];
      }
      // Only scalar values survive: the cookie is the user's own, but nothing structured is expected in it.
      const scalars = Object.fromEntries(
        Object.entries(properties).filter(([, value]) =>
          ['string', 'number', 'boolean'].includes(typeof value),
        ),
      );
      const when = typeof at === 'number' && at <= now && now - at < 10 * 60_000 ? at : now;
      return [{ name, properties: scalars, at: when }];
    });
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
  appVersion,
  locale,
  children,
}: {
  consent: ConsentState;
  minor: boolean;
  signedIn: boolean;
  appVersion: string;
  locale: string;
  children: React.ReactNode;
}) {
  const queue = useRef<AnalyticsQueue | null>(null);
  const pathname = usePathname();
  const settings = useRef({ consent, minor, signedIn, appVersion, locale });
  settings.current = { consent, minor, signedIn, appVersion, locale };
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
      queue.current = new AnalyticsQueue(settings.current);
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
  }, []);

  useEffect(() => {
    const current = ensure();
    current.configure({ consent, minor, signedIn, appVersion, locale });
    for (const pending of takePendingEvents()) {
      // The pending cookie is validated by name; its values are the enumerations the action wrote.
      current.track(
        pending.name,
        pending.properties as unknown as AnalyticsEventProperties[typeof pending.name],
        pending.at,
      );
    }
  }, [ensure, consent, minor, signedIn, appVersion, locale, pathname]);

  useEffect(() => {
    const hide = () => queue.current?.flushOnHide();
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
    };
  }, []);

  const track = useCallback(
    <N extends AnalyticsEventName>(name: N, properties: AnalyticsEventProperties[N]) => {
      // Configured first: a page's effect can run in the same commit as a new consent reading, before the
      // provider's own effect has applied it, and must be judged against the new one.
      const current = ensure();
      current.configure(settings.current);
      current.track(name, properties);
    },
    [ensure],
  );
  const previousPath = useCallback(() => paths.current.previous, []);
  const value = useMemo(() => ({ track, previousPath }), [track, previousPath]);

  return <AnalyticsContext.Provider value={value}>{children}</AnalyticsContext.Provider>;
}
