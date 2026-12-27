import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { jsx, jsxs, Fragment } from 'react/jsx-runtime';
import type { ReactElement } from 'react';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';

const code = ts.transpileModule(
  readFileSync(new URL('./NotificationReadSubmit.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const receiptHref = '/notifications?tab=requests&cursor=current#notification-description-owned';
const fallback =
  '/notifications?tab=requests&cursor=current&readError=1#notification-description-owned';
function mount(action: () => Promise<unknown>) {
  let mountedValue = false,
    effect: (() => void) | undefined;
  const lock = { current: false };
  let pending = false;
  let task: Promise<unknown> | undefined;
  const fresh = vi.fn();
  const window = { fixture: true };
  const dependencies: Record<string, unknown> = {
    react: {
      useRef: () => lock,
      useState: () => [
        mountedValue,
        (next: boolean) => {
          mountedValue = next;
        },
      ],
      useEffect: (run: () => void) => {
        effect = run;
      },
      useTransition: () => [
        pending,
        (work: () => Promise<unknown>) => {
          pending = true;
          task = work().finally(() => {
            pending = false;
          });
        },
      ],
    },
    'react/jsx-runtime': { jsx, jsxs, Fragment },
    './read-navigation': { freshNotificationDocument: fresh },
  };
  type Component = typeof import('./NotificationReadSubmit').NotificationReadSubmit;
  const target = {} as { NotificationReadSubmit: Component };
  const evaluate = compileFunction(code, ['exports', 'require', 'window']) as (
    out: typeof target,
    require: (key: string) => unknown,
    window: { fixture: boolean },
  ) => void;
  evaluate(
    target,
    (key) => {
      if (!(key in dependencies)) throw Error('Unexpected component dependency');
      return dependencies[key];
    },
    window,
  );
  const render = () =>
    target.NotificationReadSubmit({
      action: action as Parameters<Component>[0]['action'],
      fallback,
      label: 'Mark as read',
      pendingLabel: 'Saving…',
      describedBy: 'notification-description-owned',
      className: 'fixture-button',
    }) as ReactElement<{
      disabled: boolean;
      onClick: () => void;
      'aria-describedby': string;
      children: string;
    }>;
  return { render, hydrate: () => effect?.(), settle: () => task, fresh, window };
}

it('SSR control is disabled and cannot acknowledge early; hydration enables exact single action and native review', async () => {
  const action = vi.fn(() => Promise.resolve({ acknowledged: true, href: receiptHref }));
  const f = mount(action);
  const before = f.render();
  expect(before.props.disabled).toBe(true);
  before.props.onClick();
  expect(action).not.toHaveBeenCalled();
  f.hydrate();
  const ready = f.render();
  expect(ready.props.disabled).toBe(false);
  expect(ready.props['aria-describedby']).toBe('notification-description-owned');
  ready.props.onClick();
  ready.props.onClick();
  expect(f.render().props.disabled).toBe(true);
  await f.settle();
  expect(action).toHaveBeenCalledOnce();
  expect(f.fresh).toHaveBeenCalledExactlyOnceWith(f.window, receiptHref, fallback);
});

it('uncertain transport is not repeated; preserves the exact read-only review fallback', async () => {
  const action = vi.fn(() => Promise.reject(new Error('synthetic lost receipt')));
  const f = mount(action);
  f.render();
  f.hydrate();
  f.render().props.onClick();
  await f.settle();
  f.render().props.onClick();
  expect(action).toHaveBeenCalledOnce();
  expect(f.fresh).toHaveBeenCalledExactlyOnceWith(f.window, fallback, fallback);
});
