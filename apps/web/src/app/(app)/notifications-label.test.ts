import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it } from 'vitest';
import type { RealtimeEvent } from './RealtimeProvider';

type Label = typeof import('./NotificationsLabel').NotificationsLabel;
type Handler = (event: RealtimeEvent) => void;
const output = ts.transpileModule(
  readFileSync(new URL('./NotificationsLabel.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'NotificationsLabel.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;

function mount() {
  const slots: unknown[] = [];
  let cursor = 0;
  let updated = false;
  let eventReceiver: Handler | undefined;
  const dependencies: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const slot = cursor++;
        if (!(slot in slots)) slots[slot] = initial;
        return [
          slots[slot],
          (value: unknown) => {
            const next =
              typeof value === 'function'
                ? (value as (previous: unknown) => unknown)(slots[slot])
                : value;
            if (!Object.is(slots[slot], next)) {
              slots[slot] = next;
              updated = true;
            }
          },
        ];
      },
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    './RealtimeProvider': {
      useRealtimeEvents: (handler: Handler) => {
        eventReceiver = handler;
      },
    },
    '@/i18n/client': {
      useT: () => (key: string, values: { count: number }) => `${key}:${values.count}`,
    },
  };
  const exports = {} as { NotificationsLabel: Label };
  const load = compileFunction(output, ['exports', 'require']) as (
    exports: { NotificationsLabel: Label },
    find: (key: string) => unknown,
  ) => void;
  load(exports, (name) => {
    if (!(name in dependencies)) throw Error(`Unexpected label dependency: ${name}`);
    return dependencies[name];
  });

  return {
    html: (initial: number | null, label = 'Notifications') => {
      // A mounted client keeps hook slots when the server provides new props. A same-component
      // render-time update requests one immediate retry; no actual stream, server or browser runs.
      for (let pass = 0; pass < 4; pass++) {
        cursor = 0;
        updated = false;
        const node = exports.NotificationsLabel({ initial, label });
        if (!updated) return renderToStaticMarkup(node);
      }
      throw Error('Mounted label did not settle its own props');
    },
    event: (type: RealtimeEvent['type'], unreadCount: unknown) => {
      if (!eventReceiver) throw Error('Mount the label before sending synthetic events');
      eventReceiver({ type, d: { unreadCount } });
    },
  };
}

it('updates a still-mounted unread badge from the newly received server count, including zero', () => {
  const label = mount();
  expect(label.html(4)).toContain('nav.unread:4</span>');
  label.event('NOTIFICATION', 6);
  expect(label.html(4)).toContain('nav.unread:6</span>');
  expect(label.html(0)).not.toContain('unread-badge');
  expect(label.html(2)).toContain('nav.unread:2</span>');
  expect(label.html(0)).not.toContain('unread-badge');
});

it('does not reconsider an identical server count on unrelated renders, and accepts a later event', () => {
  const label = mount();
  expect(label.html(2)).toContain('nav.unread:2</span>');
  label.event('NOTIFICATION', 110);
  expect(label.html(2, 'Alerts')).toContain('99+');
  expect(label.html(2)).toContain('nav.unread:110</span>');
  label.event('TYPING', 0);
  label.event('NOTIFICATION', '0');
  expect(label.html(2)).toContain('nav.unread:110</span>');
});

it('keeps realtime subscribed after a changed server count has been adopted', () => {
  const label = mount();
  expect(label.html(2)).toContain('nav.unread:2</span>');
  expect(label.html(1)).toContain('nav.unread:1</span>');
  label.event('NOTIFICATION', 3);
  expect(label.html(1)).toContain('nav.unread:3</span>');
});

it('treats a missing server read differently from an authoritative zero', () => {
  const label = mount();
  expect(label.html(null)).not.toContain('unread-badge');
  expect(label.html(4)).toContain('nav.unread:4</span>');
  label.event('NOTIFICATION', 7);
  expect(label.html(null)).toContain('nav.unread:7</span>');
  expect(label.html(0)).not.toContain('unread-badge');
});
