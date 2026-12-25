import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
type Component = typeof import('./ModerationButton').ModerationButton;
type Props = {
  children?: ReactNode;
  role?: string;
  type?: string;
  disabled?: boolean;
  onClick?: () => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
};
const action = vi.fn();
const output = ts.transpileModule(
  readFileSync(new URL('./ModerationButton.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'ModerationButton.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(output, ['exports', 'require']) as (
  exports: { ModerationButton: Component },
  require: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
function fixture() {
  const hooks: unknown[] = [];
  let at = 0;
  let locked = false;
  const acquire = vi.fn(() => {
    if (locked) return false;
    locked = true;
    return true;
  });
  const release = vi.fn(() => {
    locked = false;
  });
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      createContext: () => ({}),
      useContext: () => ({ locked, acquire, release }),
      useState: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = initial;
        return [
          hooks[slot],
          (value: unknown) => {
            hooks[slot] = value;
          },
        ];
      },
      useRef: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = { current: initial };
        return hooks[slot];
      },
    },
  };
  const compiled = {} as { ModerationButton: Component };
  load(compiled, (name) => {
    if (!(name in deps)) throw new Error(name);
    return deps[name];
  });
  function render() {
    at = 0;
    const nodes = elements(
      compiled.ModerationButton({
        action,
        fields: { commentId: 'fixture' },
        label: 'Delete',
        pendingLabel: 'Deleting…',
        confirm: 'Delete this comment?',
      }),
    );
    return {
      click: (label: string) => {
        const fn = nodes.find((n) => n.type === 'button' && n.props.children === label)?.props
          .onClick;
        if (!fn) throw new Error(label);
        fn();
      },
      submit: () => {
        const fn = nodes.find((n) => n.type === 'form')?.props.onSubmit;
        if (!fn) throw new Error('form');
        fn({ preventDefault: () => {} });
      },
      status: nodes.find((n) => n.props.role === 'status')?.props.children,
      error: nodes.find((n) => n.props.role === 'alert')?.props.children,
      hasButton: (label: string) =>
        nodes.some((n) => n.type === 'button' && n.props.children === label),
    };
  }
  return { render, acquire, release };
}
beforeEach(() => vi.resetAllMocks());
it('requires explicit confirmation, one action, then keeps row locked until refresh', async () => {
  const view = fixture();
  view.render().click('Delete');
  expect(action).not.toHaveBeenCalled();
  action.mockResolvedValue({ done: 'Deleted' });
  const form = view.render();
  form.submit();
  form.submit();
  await settle();
  expect(action).toHaveBeenCalledTimes(1);
  expect(view.release).not.toHaveBeenCalled();
  expect(view.render().status).toBe('Deleted');
  expect(view.render().hasButton('Refresh comments')).toBe(true);
});
it('ambiguous transport never replays, never announces success, only explicit read refresh', async () => {
  const view = fixture();
  view.render().click('Delete');
  action.mockRejectedValue(Error('transport'));
  view.render().submit();
  await settle();
  expect(view.render().status).toBeUndefined();
  expect(view.render().error).toContain('could not be confirmed');
  expect(view.render().hasButton('Check current state')).toBe(true);
  expect(view.release).not.toHaveBeenCalled();
  expect(action).toHaveBeenCalledTimes(1);
});
