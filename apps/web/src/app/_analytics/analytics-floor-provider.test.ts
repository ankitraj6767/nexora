import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { AnalyticsConsentFloor, ANALYTICS_PRIVACY_CHANNEL } from '@/lib/analytics/consent-floor';
import { PENDING_EVENTS_COOKIE, readScopedPendingEvents } from '@/lib/analytics/catalogue';
import { ForegroundSession } from '@/lib/analytics/foreground-session';
import type { QueueSettings } from '@/lib/analytics/queue';
const ownerA: QueueSettings = {
  scope: 'as_' + 'a'.repeat(64),
  signedIn: true,
  consent: 'granted',
  minor: false,
  appVersion: 'fixture',
  locale: 'en',
};
const ownerB = { ...ownerA, scope: 'as_' + 'b'.repeat(64) };

it('actual provider applies local withdrawal before any later event, ignores foreign signal and never grants another scope', () => {
  const slots: unknown[] = [];
  const effects: (() => unknown)[] = [];
  let cursor = 0;
  let messageHandler: ((event: { data: unknown }) => void) | undefined;
  const posted = vi.fn();
  class MockChannel {
    constructor(public name: string) {}
    postMessage = posted;
    addEventListener(_name: string, fn: typeof messageHandler) {
      messageHandler = fn;
    }
    removeEventListener = vi.fn();
    close = vi.fn();
  }
  const configured: QueueSettings[] = [];
  const tracker = vi.fn();
  class MockQueue {
    constructor(settings: QueueSettings) {
      configured.push(settings);
    }
    configure(settings: QueueSettings) {
      configured.push(settings);
    }
    foregroundGate = () => null;
    beginForeground = vi.fn();
    endForeground = vi.fn();
    abandonForeground = vi.fn();
    track = tracker;
    flushOnHide = vi.fn();
    dispose = vi.fn();
  }
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      createContext: () => ({ Provider: () => null }),
      useContext: () => null,
      useRef(initial: unknown) {
        const at = cursor++;
        if (!(at in slots)) slots[at] = { current: initial };
        return slots[at];
      },
      useCallback: (fn: unknown) => fn,
      useMemo: (fn: () => unknown) => fn(),
      useEffect: (fn: () => unknown) => effects.push(fn),
    },
    'next/navigation': { usePathname: () => '/settings/privacy' },
    '@/lib/analytics/catalogue': { PENDING_EVENTS_COOKIE, readScopedPendingEvents },
    '@/lib/analytics/queue': { AnalyticsQueue: MockQueue },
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
  ]) as (
    target: typeof exports,
    find: (name: string) => unknown,
    window: unknown,
    document: unknown,
    channel: unknown,
  ) => void;
  load(
    exports,
    (name) => {
      if (!(name in deps)) throw Error('Unknown dependency ' + name);
      return deps[name];
    },
    {
      sessionStorage: { getItem: () => '1', setItem: vi.fn() },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
    {
      cookie: '',
      visibilityState: 'hidden',
      hasFocus: () => false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
    MockChannel,
  );
  type Value = {
    withdrawAnalytics: () => void;
    track: (name: 'app_opened', properties: { coldStart: boolean }) => void;
  };
  function render(settings: QueueSettings): Value {
    cursor = 0;
    const node = (
      exports.AnalyticsProvider as typeof import('./AnalyticsProvider').AnalyticsProvider
    )({ ...settings, children: null });
    return (node.props as { value: Value }).value;
  }
  const first = render(ownerA);
  effects.splice(0).forEach((fn) => fn());
  first.withdrawAnalytics();
  expect(configured.at(-1)?.consent).toBe('denied');
  expect(posted).toHaveBeenCalledExactlyOnceWith({
    kind: 'analytics-opt-out',
    scope: ownerA.scope,
  });
  first.track('app_opened', { coldStart: false });
  expect(configured.at(-1)?.consent).toBe('denied');
  // A Flight render that still reports the old grant must not lift the document-local floor.
  render(ownerA).track('app_opened', { coldStart: false });
  expect(configured.at(-1)?.consent).toBe('denied');
  const next = render(ownerB);
  next.track('app_opened', { coldStart: false });
  expect(configured.at(-1)?.consent).toBe('granted');
  const count = configured.length;
  messageHandler?.({ data: { kind: 'analytics-opt-out', scope: ownerA.scope } });
  expect(configured).toHaveLength(count);
  messageHandler?.({ data: { kind: 'analytics-opt-out', scope: ownerB.scope } });
  expect(configured.at(-1)?.consent).toBe('denied');
  expect(posted).toHaveBeenCalledTimes(1);
});
