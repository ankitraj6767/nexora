import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { MessageView } from '@/lib/types';
import { exactConfirmedText, visibleConfirmedTexts } from './confirmed-message-projection';

const viewer = '11111111-1111-4111-8111-111111111111';
const chat = '22222222-2222-4222-8222-222222222222';
const clientId = '33333333-3333-4333-8333-333333333333';
const id = '44444444-4444-4444-8444-444444444444';
const other = '55555555-5555-4555-8555-555555555555';
const options = { expectedViewerId: viewer, clientId };
const message: MessageView = {
  id,
  conversationId: chat,
  senderId: viewer,
  clientId,
  kind: 'TEXT',
  body: 'Exact first contact',
  media: [],
  reactionCount: 0,
  readBy: [],
  editedFlag: false,
  deletedForEveryone: false,
  pendingReview: false,
  sentAt: '2026-12-25T12:00:00Z',
};
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
async function settle() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}
const source = ts.transpileModule(
  readFileSync(new URL('./ConfirmedMessageProjection.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;

function mount() {
  let cursor = 0;
  let currentViewer = viewer;
  let currentSource = 'empty';
  let sourceIds: string[] = [];
  let enabled = true;
  const slots: unknown[] = [];
  const timers = new Map<number, () => void>();
  let timerId = 0;
  const refresh = vi.fn();
  const check = vi.fn<(...args: unknown[]) => Promise<{ ok: boolean; message?: MessageView }>>();
  const current: { value?: unknown } = {};
  const provider = ({ children }: { children: ReactNode }) => children;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      createContext: (value: unknown) => {
        current.value = value;
        return { Provider: provider };
      },
      useContext: () => current.value,
      useState(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (next: unknown) => {
            slots[i] =
              typeof next === 'function'
                ? (next as (previous: unknown) => unknown)(slots[i])
                : next;
          },
        ];
      },
      useRef(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i];
      },
      useEffect: (effect: () => void | (() => void)) => {
        effect();
      },
    },
    'next/navigation': { useRouter: () => ({ refresh }) },
    'next/link': { default: ({ children }: { children: ReactNode }) => jsx('a', { children }) },
    '@/i18n/client': { useT: () => (key: string) => key },
    '@/app/_post/reactions': { useReactionViewer: () => currentViewer },
    '../messaging-actions': { checkSentMessage: check },
    './confirmed-message-projection': { exactConfirmedText, visibleConfirmedTexts },
  };
  const exports = {} as typeof import('./ConfirmedMessageProjection');
  const load = compileFunction(source, ['exports', 'require'], {
    contextExtensions: [
      {
        setTimeout: (fn: () => void) => {
          const n = ++timerId;
          timers.set(n, fn);
          return n;
        },
        clearTimeout: (n: number) => timers.delete(n),
      },
    ],
  }) as (target: typeof exports, require: (key: string) => unknown) => void;
  load(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected confirmed message fixture ' + key);
    return deps[key];
  });
  function render() {
    cursor = 0;
    const tree = exports.ConfirmedMessageProvider({
      viewerId: viewer,
      conversationId: chat,
      enabled,
      source: currentSource,
      sourceIds,
      children: null,
    }) as ReactElement<{ value: ReturnType<typeof exports.useConfirmedMessageProjection> }>;
    if (tree.type !== provider)
      return {
        accept: (
          ..._args: Parameters<ReturnType<typeof exports.useConfirmedMessageProjection>['accept']>
        ) => false,
        html: renderToStaticMarkup(tree),
      };
    current.value = tree.props.value;
    const serverRows = sourceIds.includes(id)
      ? [jsx('li', { children: 'Exact first contact' }, id)]
      : [];
    const html = renderToStaticMarkup(
      exports.ConfirmedMessageList({
        rows: serverRows,
        empty: jsx('p', { children: 'No messages yet.' }),
        reviewHref: `/messages/${chat}`,
      }),
    );
    return { accept: tree.props.value.accept, html };
  }
  return {
    render,
    check,
    refresh,
    source: (s: string, ids: string[]) => {
      currentSource = s;
      sourceIds = ids;
    },
    viewer: (v: string) => {
      currentViewer = v;
    },
    disable: () => {
      enabled = false;
    },
    expire: () => {
      for (const fn of [...timers.values()]) fn();
    },
  };
}

it('actual confirmed message UI bridges stale empty history until independent authorized row arrives, without duplicate or replay', async () => {
  const f = mount();
  const read = deferred<{ ok: boolean; message?: MessageView }>();
  f.check.mockReturnValueOnce(read.promise);
  expect(f.render().html).toContain('No messages yet.');
  expect(f.render().accept(message, 'Exact first contact', options, false)).toBe(true);
  expect(f.render().html).toContain('Exact first contact');
  expect(f.render().html).toContain('data-message-send-state="sent"');
  expect(f.render().html).toContain('messages.sentStatus');
  expect(f.render().html).not.toContain('Delivered');
  expect(f.render().html).not.toContain('No messages yet.');
  expect(f.check).toHaveBeenCalledExactlyOnceWith(chat, 'Exact first contact', options);
  read.resolve({ ok: true, message });
  await settle();
  expect(f.refresh).toHaveBeenCalledTimes(1);
  f.source('authoritative row', [id]);
  const actual = f.render().html;
  expect(actual.match(/Exact first contact/g)).toHaveLength(1);
  expect(actual).not.toContain('data-confirmed-message');
  f.source('empty', []);
  expect(f.render().html).not.toContain('Exact first contact');
});
it('denied/unavailable read and retirement remove only the temporary text, never invent a visible message', async () => {
  const f = mount();
  f.check.mockResolvedValueOnce({ ok: false });
  f.render().accept(message, 'Exact first contact', options, false);
  expect(f.render().html).toContain('Exact first contact');
  await settle();
  const unresolved = f.render().html;
  expect(unresolved).not.toContain('Exact first contact');
  expect(unresolved).not.toContain('data-message-send-state');
  expect(unresolved).toContain('messages.confirmedReadPending');
  expect(f.refresh).not.toHaveBeenCalled();
  f.viewer(other);
  expect(f.render().html).not.toContain('messages.confirmedReadPending');
  f.viewer(viewer);
  expect(f.render().accept(message, 'Exact first contact', options, false)).toBe(false);
});
it('older/read-only page never projects a sent receipt; exact read confirmation is bounded without a second read', () => {
  const f = mount();
  f.disable();
  expect(f.render().accept(message, 'Exact first contact', options, false)).toBe(false);
  expect(f.check).not.toHaveBeenCalled();
  const g = mount();
  expect(g.render().accept(message, 'Exact first contact', options, true)).toBe(true);
  expect(g.check).not.toHaveBeenCalled();
  expect(g.refresh).toHaveBeenCalledTimes(1);
  expect(g.render().html).toContain('Exact first contact');
  g.expire();
  expect(g.render().html).not.toContain('Exact first contact');
  expect(g.render().html).toContain('messages.confirmedReadPending');
});
