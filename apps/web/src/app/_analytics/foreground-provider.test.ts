import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { ForegroundSession } from '@/lib/analytics/foreground-session';
import { AnalyticsConsentFloor, ANALYTICS_PRIVACY_CHANNEL } from '@/lib/analytics/consent-floor';
import { PENDING_EVENTS_COOKIE, readScopedPendingEvents } from '@/lib/analytics/catalogue';
import type { QueueSettings, ForegroundReceipt } from '@/lib/analytics/queue';

it('provider measures only actual foreground and ends before pagehide flush; opt-out drops a pending interval', () => {
  let now = 0;
  let focused = true;
  let visibility: 'visible' | 'hidden' = 'visible';
  const events = new Map<string, (event: Event) => void>();
  const effects: (() => unknown)[] = [];
  const calls: string[] = [];
  let n = 0;
  class Queue {
    private settings: QueueSettings;
    constructor(settings: QueueSettings) {
      this.settings = settings;
    }
    configure(settings: QueueSettings) {
      this.settings = settings;
    }
    foregroundGate() {
      return this.settings.consent === 'granted' ? this.settings.scope : null;
    }
    beginForeground() {
      calls.push('begin');
      if (!this.settings.scope) throw Error('Missing fixture scope');
      return { scope: this.settings.scope, id: String(++n) };
    }
    endForeground(_receipt: ForegroundReceipt, duration: number, screens: number) {
      calls.push('end:' + duration + ':' + screens);
    }
    abandonForeground() {
      calls.push('abandon');
    }
    flushOnHide() {
      calls.push('flush');
    }
    track = vi.fn();
    dispose = vi.fn();
  }
  const scope = 'as_' + 'a'.repeat(64);
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      createContext: () => ({ Provider: () => null }),
      useContext: () => null,
      useRef: (current: unknown) => ({ current }),
      useCallback: (fn: unknown) => fn,
      useMemo: (fn: () => unknown) => fn(),
      useEffect: (fn: () => unknown) => effects.push(fn),
    },
    'next/navigation': { usePathname: () => '/synthetic' },
    '@/lib/analytics/catalogue': { PENDING_EVENTS_COOKIE, readScopedPendingEvents },
    '@/lib/analytics/queue': { AnalyticsQueue: Queue },
    '@/lib/analytics/foreground-session': { ForegroundSession },
    '@/lib/analytics/consent-floor': { AnalyticsConsentFloor, ANALYTICS_PRIVACY_CHANNEL },
  };
  const code = ts.transpileModule(
    readFileSync(new URL('./AnalyticsProvider.tsx', import.meta.url), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
  const exports: Record<string, unknown> = {};
  const load = compileFunction(code, [
    'exports',
    'require',
    'window',
    'document',
    'BroadcastChannel',
    'performance',
    'setTimeout',
    'clearTimeout',
  ]) as (
    target: typeof exports,
    find: (name: string) => unknown,
    window: unknown,
    document: unknown,
    channel: unknown,
    performance: unknown,
    setTimeout: unknown,
    clearTimeout: unknown,
  ) => void;
  const listeners = {
    addEventListener: (name: string, fn: (event: Event) => void) => {
      events.set(name, fn);
    },
    removeEventListener: vi.fn(),
  };
  load(
    exports,
    (name) => dependencies[name],
    { ...listeners, sessionStorage: { getItem: () => '1', setItem: vi.fn() } },
    {
      ...listeners,
      cookie: '',
      get visibilityState() {
        return visibility;
      },
      hasFocus: () => focused,
    },
    undefined,
    { now: () => now },
    () => 1,
    () => undefined,
  );
  const provider = (
    exports.AnalyticsProvider as typeof import('./AnalyticsProvider').AnalyticsProvider
  )({
    consent: 'granted',
    minor: false,
    signedIn: true,
    scope,
    appVersion: 'fixture',
    locale: 'en',
    children: null,
  });
  const value = (provider.props as { value: { withdrawAnalytics: () => void } }).value;
  effects.forEach((effect) => effect());
  expect(calls).toEqual(['begin']);
  const fire = (name: string) => events.get(name)?.(new Event(name));
  now = 300;
  fire('blur'); // browser focus property may lag the actual blur notification
  focused = false;
  visibility = 'hidden';
  fire('visibilitychange');
  now = 1000;
  focused = true;
  visibility = 'visible';
  fire('visibilitychange');
  now = 1200;
  fire('pagehide');
  expect(calls).toEqual(['begin', 'flush', 'end:500:1', 'flush']);
  now = 1300;
  fire('pageshow');
  expect(calls.at(-1)).toBe('begin');
  value.withdrawAnalytics();
  expect(calls.at(-1)).toBe('abandon');
  now = 1400;
  fire('pagehide');
  expect(calls.at(-1)).toBe('flush');
  expect(calls.filter((call) => call.startsWith('end:'))).toHaveLength(1);
});
