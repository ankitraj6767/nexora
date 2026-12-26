import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
type Props = {
  children?: ReactNode;
  label?: string;
  disabled?: boolean;
  id?: string;
  value?: string;
  onConfirm?: () => Promise<void>;
  onClick?: () => void;
  onChange?: (event: { target: { value: string } }) => void;
  userId?: string;
  handle?: string;
};
type Component = typeof import('./ContactReveal').ContactReveal;
const reveal = vi.fn();
const first = '00000000-0000-4000-8000-000000000001';
const second = '00000000-0000-4000-8000-000000000002';
const reason = 'Synthetic authorized contact review';
const email = 'synthetic@example.invalid';
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
const source = ts.transpileModule(
  readFileSync(new URL('./ContactReveal.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'ContactReveal.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { ContactReveal: Component },
  dep: (name: string) => unknown,
) => void;
function fixture() {
  let hooks: unknown[] = [],
    at = 0,
    key: string | null = null;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': { default: 'fixture-link' },
    '@/lib/limits': { JUSTIFICATION_MIN: 20, REASON_MAX: 500 },
    '../../Confirm': { ConfirmButton: 'fixture-confirm', Feedback: 'fixture-feedback' },
    './actions': { revealContact: reveal },
    react: {
      useRef: (v: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = { current: v };
        return hooks[i];
      },
      useState: (v: unknown) => {
        const i = at++;
        const state = hooks;
        if (!(i in state)) state[i] = v;
        return [
          state[i],
          (next: unknown) => {
            state[i] = next;
          },
        ];
      },
    },
  };
  const exports = {} as { ContactReveal: Component };
  load(exports, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return {
    render: (userId = first) => {
      const wrapper = exports.ContactReveal({ userId, handle: 'synthetic' });
      if (!isValidElement<Props>(wrapper) || typeof wrapper.type !== 'function')
        throw Error('Missing target-scoped component');
      if (wrapper.key !== key) {
        hooks = [];
        key = wrapper.key;
      }
      at = 0;
      const nodes = elements((wrapper.type as Component)({ userId, handle: 'synthetic' }));
      return {
        key,
        reason: nodes.find((n) => n.props.id === 'contact-justification')?.props,
        confirm: nodes.find((n) => n.type === 'fixture-confirm')?.props,
        hide: nodes.find((n) => n.type === 'button' && n.props.children === 'Hide')?.props,
        email: nodes.some((n) => n.type === 'dd' && n.props.children === email),
        audit: nodes.some((n) => n.type === 'fixture-link'),
      };
    },
  };
}
beforeEach(() => vi.resetAllMocks());
it('requires explicit confirmation; exact contact is transient and hide removes it', async () => {
  const f = fixture();
  expect(f.render().confirm?.disabled).toBe(true);
  f.render().reason?.onChange?.({ target: { value: reason } });
  expect(reveal).not.toHaveBeenCalled();
  reveal.mockResolvedValue({ contact: { userId: first, email }, success: 'Read' });
  await f.render().confirm?.onConfirm?.();
  expect(reveal).toHaveBeenCalledExactlyOnceWith(first, reason);
  expect(f.render().email).toBe(true);
  f.render().hide?.onClick?.();
  expect(f.render().email).toBe(false);
});
it('target change remounts scoped display; late original read never appears on new target', async () => {
  const f = fixture();
  f.render().reason?.onChange?.({ target: { value: reason } });
  let finish: (result: unknown) => void = () => undefined;
  reveal.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const pending = f.render().confirm?.onConfirm?.();
  expect(f.render(second).key).toBe(second);
  finish({ contact: { userId: first, email }, success: 'Read' });
  await pending;
  expect(f.render(second).email).toBe(false);
  expect(f.render(second).reason?.value).toBe('');
  expect(reveal).toHaveBeenCalledOnce();
});
it('wrong target or lost response withholds details and offers audit only, no replay', async () => {
  const f = fixture();
  f.render().reason?.onChange?.({ target: { value: reason } });
  reveal.mockResolvedValue({ contact: { userId: second, email }, success: 'Read' });
  await f.render().confirm?.onConfirm?.();
  expect(f.render().email).toBe(false);
  expect(f.render().audit).toBe(true);
  expect(f.render().confirm?.disabled).toBe(true);
  await f.render().confirm?.onConfirm?.();
  expect(reveal).toHaveBeenCalledOnce();
});
it('lost contact response preserves reason, withholds details and prevents duplicate confirmation', async () => {
  const f = fixture();
  f.render().reason?.onChange?.({ target: { value: reason } });
  let reject: (reason: unknown) => void = () => undefined;
  reveal.mockReturnValue(
    new Promise((_resolve, r) => {
      reject = r;
    }),
  );
  const confirm = f.render().confirm?.onConfirm;
  const pending = confirm?.();
  await confirm?.();
  expect(reveal).toHaveBeenCalledOnce();
  reject(new Error(email));
  await pending;
  expect(f.render().email).toBe(false);
  expect(f.render().reason?.value).toBe(reason);
  expect(f.render().audit).toBe(true);
  expect(f.render().confirm?.disabled).toBe(true);
});
