import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
type Component = typeof import('./PostActions').PostActions;
type Props = {
  children?: ReactNode;
  type?: string;
  role?: string;
  onClick?: () => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
};
const postId = '00000000-0000-4000-8000-000000000001';
const remove = vi.fn(),
  read = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./PostActions.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'PostActions.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { PostActions: Component },
  dependency: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
function fixture() {
  const hooks: unknown[] = [];
  let at = 0;
  const onDeleted = vi.fn();
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    './actions': { deletePost: remove, readDeletePost: read },
    react: {
      useState: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = initial;
        return [
          hooks[slot],
          (v: unknown) => {
            hooks[slot] = v;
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
  const compiled = {} as { PostActions: Component };
  load(compiled, (name) => {
    if (!(name in deps)) throw new Error(name);
    return deps[name];
  });
  function render() {
    at = 0;
    const nodes = elements(compiled.PostActions({ postId, onDeleted }));
    return {
      click: (label: string) => {
        const fn = nodes.find((n) => n.type === 'button' && n.props.children === label)?.props
          .onClick;
        if (!fn) throw new Error(label);
        fn();
      },
      hasButton: (label: string) =>
        nodes.some((n) => n.type === 'button' && n.props.children === label),
      submit: () => {
        const fn = nodes.find((n) => n.type === 'form')?.props.onSubmit;
        if (!fn) throw new Error('form');
        fn({ preventDefault: () => {} });
      },
      error: nodes.find((n) => n.props.role === 'alert')?.props.children,
    };
  }
  return { render, onDeleted };
}
beforeEach(() => vi.resetAllMocks());
it('requires two clicks and cancel never writes; repeated confirm triggers one exact 204 callback', async () => {
  const view = fixture();
  view.render().click('Delete');
  view.render().click('Cancel');
  expect(remove).not.toHaveBeenCalled();
  view.render().click('Delete');
  remove.mockResolvedValue({ deletedId: postId });
  const same = view.render();
  same.submit();
  same.submit();
  await settle();
  expect(remove).toHaveBeenCalledExactlyOnceWith({ postId });
  expect(view.onDeleted).toHaveBeenCalledTimes(1);
});
it('unknown transport never claims deleted even if readback is unavailable', async () => {
  const view = fixture();
  view.render().click('Delete');
  remove.mockRejectedValue(Error('transport'));
  view.render().submit();
  await settle();
  expect(view.render().hasButton('Check current post')).toBe(true);
  expect(view.onDeleted).not.toHaveBeenCalled();
  read.mockResolvedValue('unavailable');
  view.render().click('Check current post');
  await settle();
  expect(view.render().error).toContain('does not confirm deletion');
  expect(view.render().hasButton('Refresh posts')).toBe(true);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(view.onDeleted).not.toHaveBeenCalled();
});
