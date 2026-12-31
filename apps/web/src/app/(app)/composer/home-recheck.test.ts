import { describe, expect, it, vi } from 'vitest';
import { startHomeRecheck } from './home-recheck';

const id = 'b1000000-8000-4000-8000-000000000000';
const origin = 'https://example.invalid';

function fixture() {
  let t = 0;
  let timer: { run: () => void; due: number } | null = null;
  let listener: (() => void) | null = null;
  const state = {
    href: origin + '/feed',
    online: true,
    visible: true,
    page: { viewerId: 'first', ids: [] as string[] },
  };
  const refresh = vi.fn();
  const launch = (
    receipt: Parameters<typeof startHomeRecheck>[0]['receipt'] = {
      ok: true,
      publishedPostId: id,
      publishedFeedPending: true,
    },
  ) =>
    startHomeRecheck(
      { receipt, currentHome: () => state.page, refresh },
      {
        href: () => state.href,
        online: () => state.online,
        visible: () => state.visible,
        now: () => t,
        schedule: (run, delay) => {
          timer = { run, due: t + delay };
          return () => {
            timer = null;
          };
        },
        watch: (stop) => {
          listener = stop;
          return () => {
            listener = null;
          };
        },
      },
    );
  return {
    state,
    launch,
    refresh,
    timer: () => timer !== null,
    stopEvent: () => listener?.(),
    advance: (at: number) => {
      t = at;
      if (timer && timer.due <= at) {
        const { run } = timer;
        timer = null;
        run();
      }
    },
  };
}

describe('Home publication recheck', () => {
  it('only rechecks valid exact receipts on the first Home route', () => {
    const f = fixture();
    for (const path of [
      '/p/' + id,
      '/feed?tab=discover',
      '/feed?before=2',
      '/feed?cursor=' + 'A'.repeat(43),
      '/feed?tab=home&tab=home',
    ]) {
      f.state.href = origin + path;
      expect(f.launch()).toBeNull();
    }
    f.state.href = origin + '/feed?tab=home';
    expect(f.launch({ ok: false, publishedPostId: id, publishedFeedPending: true })).toBeNull();
    expect(f.launch({ ok: true, publishedPostId: 'other', publishedFeedPending: true })).toBeNull();
    expect(f.launch()).toBeTypeOf('function');
  });
  it('does no work for a visible receipt, then only the bounded reads for a pending one', () => {
    const f = fixture();
    f.state.page.ids = [id];
    expect(f.launch()).toBeNull();
    f.state.page.ids = ['other'];
    f.launch();
    f.advance(1199);
    expect(f.refresh).not.toHaveBeenCalled();
    for (const at of [1200, 3600, 8500, 13000]) f.advance(at);
    expect(f.refresh).toHaveBeenCalledTimes(3);
    expect(f.timer()).toBe(false);
  });
  it('allows one recovery read when the server saw the post but Home did not', () => {
    const f = fixture();
    expect(f.launch({ ok: true, publishedPostId: id })).toBeTypeOf('function');
    f.advance(1199);
    expect(f.refresh).not.toHaveBeenCalled();
    f.advance(1200);
    f.advance(3600);
    f.advance(8500);
    expect(f.refresh).toHaveBeenCalledTimes(1);
    expect(f.timer()).toBe(false);
  });
  it('does not spend the recovery read once the exact post renders or the viewer changes', () => {
    for (const change of [
      (f: ReturnType<typeof fixture>) => {
        f.state.page.ids = [id];
      },
      (f: ReturnType<typeof fixture>) => {
        f.state.page.viewerId = 'different';
      },
    ]) {
      const f = fixture();
      expect(f.launch({ ok: true, publishedPostId: id })).toBeTypeOf('function');
      change(f);
      f.advance(1200);
      expect(f.refresh).not.toHaveBeenCalled();
      expect(f.timer()).toBe(false);
    }
  });
  it('hash-only navigation keeps the scope, exact post presence stops future reads', () => {
    const f = fixture();
    f.launch();
    f.state.href += '#main';
    f.advance(1200);
    f.state.page.ids = [id];
    f.advance(3600);
    expect(f.refresh).toHaveBeenCalledTimes(1);
    expect(f.timer()).toBe(false);
  });
  it('stops on route or account switch, offline, hidden, event, or supersession', () => {
    const stopCases: ((f: ReturnType<typeof fixture>, stop: () => void) => void)[] = [
      (f) => {
        f.state.href += '?before=next';
      },
      (f) => {
        f.state.page.viewerId = 'next';
      },
      (f) => {
        f.state.visible = false;
      },
      (f) => {
        f.state.online = false;
      },
      (f) => f.stopEvent(),
      (_f, stop) => stop(),
    ];
    for (const stopCase of stopCases) {
      const f = fixture();
      const stop = f.launch();
      if (!stop) throw new Error('expected eligible fixture');
      stopCase(f, stop);
      f.advance(1200);
      expect(f.refresh).not.toHaveBeenCalled();
      expect(f.timer()).toBe(false);
    }
  });
  it('never catches up overlapping timers or sends a read after the deadline', () => {
    const late = fixture();
    late.launch();
    late.advance(9400);
    expect(late.refresh).toHaveBeenCalledTimes(1);
    expect(late.timer()).toBe(false);

    const expired = fixture();
    expired.launch();
    expired.advance(12000);
    expect(expired.refresh).not.toHaveBeenCalled();
  });
});
