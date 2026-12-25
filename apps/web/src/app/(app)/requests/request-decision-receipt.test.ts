import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';

type Result = { ok: boolean; code?: string; error?: string };
type Props = { children?: ReactNode; disabled?: boolean; role?: string; onClick?: () => void };
function nodes(node: ReactNode): ReactElement<Props>[] {
  return isValidElement<Props>(node)
    ? [node, ...Children.toArray(node.props.children).flatMap(nodes)]
    : [];
}
const output = ts.transpileModule(
  readFileSync(new URL('./RequestActions.tsx', import.meta.url), 'utf8'),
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
  const state: unknown[] = [];
  let pending: Promise<void> | undefined;
  const approve = vi.fn<(id: string) => Promise<Result>>(() => Promise.resolve({ ok: true }));
  const reject = vi.fn<(id: string) => Promise<Result>>(() => Promise.resolve({ ok: true }));
  const exports = {} as typeof import('./RequestActions');
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useState(initial: unknown) {
        const i = cursor++;
        if (!(i in state)) state[i] = initial;
        return [
          state[i],
          (next: unknown) => {
            state[i] = next;
          },
        ];
      },
      useRef(initial: unknown) {
        const i = cursor++;
        if (!(i in state)) state[i] = { current: initial };
        return state[i];
      },
      useTransition: () => [
        Boolean(pending),
        (action: () => Promise<void>) => {
          pending = action().finally(() => {
            pending = undefined;
          });
        },
      ],
    },
    '@/i18n/client': { useT: () => (key: string) => key },
    '../graph-actions': { approveFollowRequest: approve, rejectFollowRequest: reject },
  };
  const load = compileFunction(output, ['exports', 'require']) as (
    exports: typeof import('./RequestActions'),
    require: (id: string) => unknown,
  ) => void;
  load(exports, (id) => {
    if (!(id in deps)) throw new Error('Unexpected dependency ' + id);
    return deps[id];
  });
  function render() {
    cursor = 0;
    const tree = nodes(exports.RequestActions({ kind: 'follow-incoming', id: 'own-edge' }));
    return {
      button: (label: string) =>
        tree.find((n) => n.type === 'button' && n.props.children === label)?.props,
      hasText: (label: string) => tree.some((n) => n.props.children === label),
      click: async (label: string) => {
        const button = tree.find((n) => n.type === 'button' && n.props.children === label);
        button?.props.onClick?.();
        await pending;
      },
    };
  }
  return { render, approve, reject };
}
it('preserves uncertainty without a positive decision or replay of either option', async () => {
  const f = mount();
  f.approve.mockResolvedValueOnce({ ok: false, code: 'RELATIONSHIP_UNCONFIRMED' });
  await f.render().click('requests.approve');
  expect(f.render().hasText('requests.approved')).toBe(false);
  expect(f.render().hasText('requests.unconfirmed')).toBe(true);
  expect(f.render().button('requests.reload')).toBeDefined();
  expect(f.render().button('requests.approve')?.disabled).toBe(true);
  expect(f.render().button('requests.decline')?.disabled).toBe(true);
  await f.render().click('requests.approve');
  await f.render().click('requests.decline');
  expect(f.approve).toHaveBeenCalledTimes(1);
  expect(f.reject).not.toHaveBeenCalled();
});
it('shows an actual confirmed request decision, never retaining a competing action', async () => {
  const f = mount();
  await f.render().click('requests.approve');
  expect(f.render().hasText('requests.approved')).toBe(true);
  expect(f.render().button('requests.decline')).toBeUndefined();
  expect(f.approve).toHaveBeenCalledExactlyOnceWith('own-edge');
});
