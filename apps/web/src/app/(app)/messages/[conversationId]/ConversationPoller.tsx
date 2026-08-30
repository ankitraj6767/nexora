'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/**
 * Pulls new messages in on an interval.
 *
 * <h2>Why this is polling and not the WebSocket gateway</h2>
 * The gateway is real, works, and is covered by 55 passing assertions — a message sent over HTTP to the
 * API genuinely arrives as a frame on a socket held by the gateway process. This surface does not use
 * it, and the reason is a deliberate architectural constraint rather than an unfinished job.
 *
 * The gateway authenticates with the same bearer JWT the REST API takes: the client's first frame must
 * be `{"t":"AUTH","token":"…"}`. This app keeps that token in an httpOnly cookie specifically so that
 * JavaScript cannot read it (adr/0012) — that property is what makes a successful XSS an incident
 * rather than a breach, because the attacker can act while the page is open but cannot steal a
 * credential that keeps working afterwards. Opening a browser socket from here would require handing
 * the token to client-side script first, which throws that away for a latency improvement.
 *
 * The honest options are a server-side relay that holds the socket per session and streams to the
 * browser over SSE, or a short-lived socket-only ticket the gateway will accept. Both are real work with
 * real security review attached. Until one exists, this polls, and the interval is chosen to be
 * obviously a poll rather than pretending to be live.
 *
 * Clients that hold their own tokens — the mobile app — should use the gateway directly and must not
 * copy this component.
 *
 * <h2>Why the interval is not shorter</h2>
 * Every tick is a full server re-render of the conversation: four API calls, one of which is the
 * history read. At one second per tick that is four requests per second per open tab, which is a
 * self-inflicted load problem long before it is a nice experience. Six seconds is slow enough to be
 * cheap and fast enough that a reply does not feel lost.
 *
 * <h2>Why it stops when the tab is hidden</h2>
 * A background tab left open overnight would otherwise poll ten times a minute forever, against a
 * conversation nobody is looking at. `visibilitychange` also gives the useful behaviour for free:
 * returning to the tab refreshes immediately, so the conversation is current the moment it is looked at
 * rather than up to six seconds later.
 */

const POLL_INTERVAL_MS = 6000;

export function ConversationPoller() {
  const router = useRouter();

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;

    function stop() {
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
    }

    function start() {
      // Guard against double-starting. `visibilitychange` can fire for reasons other than a genuine
      // hidden→visible transition, and two live intervals would double the request rate invisibly.
      if (timer !== undefined) {
        return;
      }
      timer = setInterval(() => router.refresh(), POLL_INTERVAL_MS);
    }

    function onVisibilityChange() {
      if (document.hidden) {
        stop();
      } else {
        // Refresh first, then resume. Coming back to a stale conversation and waiting out a full
        // interval is the one moment the delay is actually noticeable.
        router.refresh();
        start();
      }
    }

    if (!document.hidden) {
      start();
    }
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [router]);

  return null;
}
