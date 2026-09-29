'use client';
import { useEffect, useRef, useState } from 'react';
import { brand } from '@nexora/design-tokens';
import { useT } from '@/i18n/client';
import { useRealtimeEvents } from '../(app)/RealtimeProvider';
import { useConnectivity } from './ConnectivityProvider';

/** How long "You're back online" stays before the banner clears itself. */
const RESTORED_MS = 4000;

function ignore() {
  // The banner only reads the stream's status; it has no use for the events themselves.
}

/**
 * The app-wide connection banner (brief §45, web equivalent).
 *
 * Three states, most serious first: the device is offline; the device is online but the site does not answer (the
 * probe in {@link useConnectivity}); the site answers but the realtime stream is down, so messages and notification
 * badges are not live. The last is the quietest — reading and posting still work — and is only shown when the
 * first two are fine, since an offline device has no live stream either and saying so twice is noise.
 *
 * <h2>Announcement</h2>
 * The `role="status"` region is always in the DOM, empty when there is nothing to say, because a live region that
 * is inserted together with its text is not reliably announced. Polite rather than assertive: losing the network
 * interrupts nothing the reader is doing, and every action that would fail says so itself.
 *
 * Sticky under the header so it stays visible while scrolling a long feed.
 */
export function OfflineBanner() {
  const t = useT();
  const { online, browserOnline, reachable, checking, check } = useConnectivity();
  const realtime = useRealtimeEvents(ignore);
  const [restored, setRestored] = useState(false);
  const wasOnline = useRef(online);

  useEffect(() => {
    if (online && !wasOnline.current) {
      setRestored(true);
      const timer = window.setTimeout(() => setRestored(false), RESTORED_MS);
      wasOnline.current = online;
      return () => window.clearTimeout(timer);
    }
    if (!online) {
      setRestored(false);
    }
    wasOnline.current = online;
    return undefined;
  }, [online]);

  let body: React.ReactNode = null;
  if (!browserOnline) {
    body = (
      <div className="nx-card flex items-center gap-12 border-warning bg-warning-subtle p-12 text-sm text-text">
        <span aria-hidden="true">⚠</span>
        <p className="min-w-0 flex-1">{t('connectivity.offline')}</p>
      </div>
    );
  } else if (!reachable) {
    body = (
      <div className="nx-card flex flex-wrap items-center gap-12 border-warning bg-warning-subtle p-12 text-sm text-text">
        <span aria-hidden="true">⚠</span>
        <p className="min-w-0 flex-1">{t('connectivity.unreachable', { brand: brand.name })}</p>
        <button
          type="button"
          className="nx-btn-secondary px-12 text-sm"
          onClick={check}
          disabled={checking}
        >
          {checking ? t('connectivity.checking') : t('connectivity.checkAgain')}
        </button>
      </div>
    );
  } else if (restored) {
    body = (
      <div className="nx-card flex items-center gap-12 border-success bg-success-subtle p-12 text-sm text-text">
        <span aria-hidden="true">✓</span>
        <p className="min-w-0 flex-1">{t('connectivity.restored')}</p>
      </div>
    );
  } else if (realtime === 'offline') {
    body = <p className="px-4 text-xs text-text-muted">{t('connectivity.liveUpdatesPaused')}</p>;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      // Never display:none — a hidden live region drops out of the accessibility tree and would not announce.
      // Empty, it has no padding and takes no space.
      className={body ? 'sticky top-[calc(theme(height.header)+8px)] z-sticky mb-16' : undefined}
    >
      {body}
    </div>
  );
}
