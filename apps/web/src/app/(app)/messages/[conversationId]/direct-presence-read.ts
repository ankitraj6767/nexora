import {
  presenceReceipt,
  type DirectPresenceScope,
  type PresenceSignal,
} from '@/lib/direct-presence';

export type PresenceRead =
  | { kind: 'ready'; signal: PresenceSignal | null }
  | { kind: 'retired' | 'unavailable' };
export async function fetchDirectPresence(
  scope: DirectPresenceScope,
  signal: AbortSignal,
): Promise<PresenceRead> {
  try {
    const params = new URLSearchParams(scope);
    const response = await fetch('/api/messages/presence?' + params.toString(), {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      signal,
    });
    if ([401, 403, 404].includes(response.status)) return { kind: 'retired' };
    if (response.status !== 200) return { kind: 'unavailable' };
    const receipt = presenceReceipt(await response.json(), scope, Date.now());
    return receipt ? { kind: 'ready', signal: receipt.signal } : { kind: 'unavailable' };
  } catch {
    return { kind: 'unavailable' };
  }
}

/** At most one selected-peer read at a time; visible tab only, retire at every uncertainty.
 * No retries, background subscription, history or persistent state. */
export function startDirectPresence({
  scope,
  document,
  read,
  apply,
  retired,
}: {
  scope: DirectPresenceScope;
  document: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'>;
  read: (scope: DirectPresenceScope, signal: AbortSignal) => Promise<PresenceRead>;
  apply: (receipt: PresenceRead) => void;
  retired: () => boolean;
}): () => void {
  let active = true;
  let inFlight: AbortController | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let lastStarted = Number.NEGATIVE_INFINITY;
  function stopRead() {
    inFlight?.abort();
    inFlight = undefined;
    clearTimeout(deadline);
    deadline = undefined;
  }
  function stopTimer() {
    clearInterval(timer);
    timer = undefined;
    stopRead();
  }
  async function reconcile() {
    if (!active || document.hidden || retired() || inFlight || Date.now() - lastStarted < 5000)
      return;
    const controller = new AbortController();
    inFlight = controller;
    lastStarted = Date.now();
    // A previous online/last-active projection is never carried through a fresh uncertain read.
    apply({ kind: 'unavailable' });
    deadline = setTimeout(() => {
      if (inFlight !== controller) return;
      stopRead();
      if (active && !retired()) apply({ kind: 'unavailable' });
    }, 8000);
    let reply: PresenceRead;
    try {
      reply = await read(scope, controller.signal);
    } catch {
      reply = { kind: 'unavailable' };
    }
    if (
      !active ||
      document.hidden ||
      retired() ||
      controller.signal.aborted ||
      inFlight !== controller
    )
      return;
    stopRead();
    apply(reply);
    if (retired()) stopTimer();
  }
  function visibility() {
    if (document.hidden || retired()) {
      stopTimer();
      if (active && !retired()) apply({ kind: 'unavailable' });
      return;
    }
    void reconcile();
    timer ??= setInterval(() => void reconcile(), 30_000);
  }
  visibility();
  document.addEventListener('visibilitychange', visibility);
  return () => {
    active = false;
    stopTimer();
    document.removeEventListener('visibilitychange', visibility);
  };
}
