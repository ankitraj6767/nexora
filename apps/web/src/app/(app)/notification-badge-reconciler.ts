import { badgeReadFromReceipt, type BadgeRead } from '@/lib/notification-unread';

export async function fetchUnreadBadge(owner: string, signal: AbortSignal): Promise<BadgeRead> {
  try {
    const response = await fetch('/api/notifications/unread-count', {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      signal,
    });
    if ([401, 403].includes(response.status)) return { kind: 'retired' };
    if (response.status !== 200) return { kind: 'unavailable' };
    return badgeReadFromReceipt(await response.json(), owner);
  } catch {
    return { kind: 'unavailable' };
  }
}

/** One owner-scoped scheduler for both navigation layouts. Never polls a hidden tab. */
export function startUnreadReconciliation({
  owner,
  period,
  firstRead,
  document,
  window,
  revision,
  read,
  apply,
  retired,
}: {
  owner: string;
  period: () => 30_000 | 60_000;
  firstRead: boolean;
  document: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'>;
  window: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  revision: () => number;
  read: (owner: string, signal: AbortSignal) => Promise<BadgeRead>;
  apply: (revision: number, receipt: BadgeRead) => void;
  retired: () => boolean;
}): () => void {
  let active = true;
  let timer: ReturnType<typeof setInterval> | undefined;
  let inFlight: AbortController | undefined;
  let lastStarted = firstRead ? Number.NEGATIVE_INFINITY : Date.now();

  function stop() {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
    inFlight?.abort();
    inFlight = undefined;
  }

  async function reconcile() {
    if (!active || document.hidden || retired() || inFlight || Date.now() - lastStarted < 5000)
      return;
    const controller = new AbortController();
    inFlight = controller;
    lastStarted = Date.now();
    const at = revision();
    let result: BadgeRead;
    try {
      result = await read(owner, controller.signal);
    } catch {
      result = { kind: 'unavailable' };
    }
    if (!active || controller.signal.aborted || inFlight !== controller) return;
    inFlight = undefined;
    apply(at, result);
    if (retired()) stop();
  }

  function resume(immediate: boolean) {
    if (!active || document.hidden || retired()) return;
    if (immediate) void reconcile();
    timer ??= setInterval(() => {
      if (Date.now() - lastStarted >= period()) void reconcile();
    }, 30_000);
  }

  function visibility() {
    if (document.hidden) stop();
    else resume(true);
  }
  function focus() {
    resume(true);
  }

  resume(firstRead);
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('focus', focus);
  return () => {
    active = false;
    stop();
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('focus', focus);
  };
}
