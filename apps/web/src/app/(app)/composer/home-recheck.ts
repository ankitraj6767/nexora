// A confirmed write can reach the author before its async fanout reaches the first Home feed.
// Retry only read-only refreshes. A receipt never establishes that the post was rendered.
const pendingDelays = [1_200, 3_600, 8_500] as const;
const renderConfirmationDelay = [1_200] as const;
const lifetime = 12_000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type HomePage = { viewerId: string; ids: string[] };
type Scope = {
  href: () => string;
  visible: () => boolean;
  online: () => boolean;
  now: () => number;
  schedule: (run: () => void, ms: number) => () => void;
  watch: (stop: () => void) => () => void;
};

function firstHome(href: string): string | null {
  const url = new URL(href);
  if (url.pathname !== '/feed') return null;
  if (url.search && (url.searchParams.size !== 1 || url.searchParams.get('tab') !== 'home')) {
    return null;
  }
  return url.origin + url.pathname + url.search;
}

function browserScope(): Scope {
  return {
    href: () => window.location.href,
    visible: () => document.visibilityState === 'visible',
    online: () => navigator.onLine,
    now: () => performance.now(),
    schedule: (run, ms) => {
      const handle = window.setTimeout(run, ms);
      return () => window.clearTimeout(handle);
    },
    watch: (stop) => {
      const onVisibility = () => {
        if (document.visibilityState !== 'visible') stop();
      };
      document.addEventListener('visibilitychange', onVisibility);
      window.addEventListener('offline', stop);
      window.addEventListener('popstate', stop);
      window.addEventListener('pagehide', stop);
      return () => {
        document.removeEventListener('visibilitychange', onVisibility);
        window.removeEventListener('offline', stop);
        window.removeEventListener('popstate', stop);
        window.removeEventListener('pagehide', stop);
      };
    },
  };
}

export function startHomeRecheck(
  {
    receipt,
    currentHome,
    refresh,
  }: {
    receipt: { ok: boolean; publishedPostId?: string; publishedFeedPending?: true };
    currentHome: () => HomePage | null;
    refresh: () => void;
  },
  scope = browserScope(),
): (() => void) | null {
  const id = receipt.publishedPostId;
  if (receipt.ok !== true || !id || !uuid.test(id)) {
    return null;
  }
  const owner = currentHome();
  if (!owner?.viewerId || owner.ids.includes(id) || !scope.online() || !scope.visible())
    return null;
  const viewerId = owner.viewerId;
  const route = firstHome(scope.href());
  if (!route) return null;

  // Feed fanout can be confirmed without the browser applying the Flight response.
  // Allow one read-only recovery when the committed post still has not rendered.
  const delays: readonly number[] =
    receipt.publishedFeedPending === true ? pendingDelays : renderConfirmationDelay;
  const begin = scope.now();
  let tick = 0;
  let stopped = false;
  let cancel = () => {};
  let unwatch = () => {};
  const stop = () => {
    stopped = true;
    cancel();
    unwatch();
  };
  const schedule = () => {
    const delay = delays[tick];
    if (delay !== undefined)
      cancel = scope.schedule(check, Math.max(0, delay - (scope.now() - begin)));
  };
  const check = () => {
    if (stopped) return;
    const current = currentHome();
    const elapsed = scope.now() - begin;
    if (
      elapsed >= lifetime ||
      firstHome(scope.href()) !== route ||
      !scope.online() ||
      !scope.visible() ||
      current?.viewerId !== viewerId ||
      current.ids.includes(id)
    ) {
      stop();
      return;
    }
    const due = delays[tick];
    if (due === undefined) {
      stop();
      return;
    }
    if (elapsed < due) {
      schedule();
      return;
    }
    // A timer after a sleeping tab gets at most one refresh; never replay skipped ticks.
    tick = delays.findIndex((delay) => delay > elapsed);
    refresh();
    if (tick >= 0) schedule();
    else stop();
  };
  unwatch = scope.watch(stop);
  schedule();
  return stop;
}
