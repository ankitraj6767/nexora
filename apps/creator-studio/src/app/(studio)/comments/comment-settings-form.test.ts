import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import * as validation from './comment-settings-receipt';
import { commentReviewOptions } from '@/lib/comment-review-options';
import type { CommentControls } from '@/lib/types';
type Component = typeof import('./CommentControlsForm').CommentControlsForm;
type Props = {
  children?: ReactNode;
  role?: string;
  type?: string;
  name?: string;
  value?: string;
  disabled?: boolean;
  onChange?: (event: { target: { value: string } }) => void;
  onClick?: () => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
};
const initial: CommentControls = {
  whoCanComment: 'EVERYONE',
  holdForReviewFrom: 'EVERYONE',
  blockedKeywords: [],
};
const save = vi.fn();
const read = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./CommentControlsForm.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'CommentControlsForm.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { CommentControlsForm: Component },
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
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    './actions': { updateCommentControls: save, readCommentControls: read },
    './comment-settings-receipt': validation,
    '@/lib/comment-review-options': { commentReviewOptions },
    react: {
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
  const compiled = {} as { CommentControlsForm: Component };
  load(compiled, (name) => {
    if (!(name in deps)) throw new Error(name);
    return deps[name];
  });
  function render() {
    at = 0;
    const nodes = elements(compiled.CommentControlsForm({ controls: initial }));
    return {
      set: (name: string, value: string) =>
        nodes.find((n) => n.props.name === name)?.props.onChange?.({ target: { value } }),
      value: (name: string) => nodes.find((n) => n.props.name === name)?.props.value,
      submit: () => {
        const fn = nodes.find((n) => n.type === 'form')?.props.onSubmit;
        if (!fn) throw new Error('form');
        fn({ preventDefault: () => {} });
      },
      check: () => {
        const fn = nodes.find(
          (n) => n.type === 'button' && n.props.children === 'Check current settings',
        )?.props.onClick;
        if (!fn) throw new Error('check');
        fn();
      },
      status: nodes.find((n) => n.props.role === 'status')?.props.children,
      error: nodes.find((n) => n.props.role === 'alert')?.props.children,
      hasSave: nodes.some(
        (n) => n.type === 'button' && n.props.children === 'Save comment settings',
      ),
    };
  }
  return { render };
}
beforeEach(() => vi.resetAllMocks());
it('retains selected levels and typed keyword draft through ambiguous save, checks current settings without another mutation', async () => {
  const view = fixture();
  view.render().set('whoCanComment', 'FRIENDS');
  view.render().set('blockedKeywords', 'Spoiler\nSPOILER');
  save.mockResolvedValue({ check: true, error: 'Unknown' });
  const form = view.render();
  form.submit();
  form.submit();
  await settle();
  expect(save).toHaveBeenCalledTimes(1);
  expect(view.render().value('whoCanComment')).toBe('FRIENDS');
  expect(view.render().value('holdForReviewFrom')).toBe('EVERYONE');
  expect(view.render().value('blockedKeywords')).toBe('Spoiler\nSPOILER');
  expect(view.render().hasSave).toBe(false);
  read.mockResolvedValue({
    saved: { ...initial, whoCanComment: 'FRIENDS', blockedKeywords: ['spoiler'] },
  });
  view.render().check();
  await settle();
  expect(view.render().status).toBe('Saved.');
  expect(view.render().value('blockedKeywords')).toBe('spoiler');
  expect(save).toHaveBeenCalledTimes(1);
});
it('different readback retains draft and allows only an explicit retry', async () => {
  const view = fixture();
  view.render().set('blockedKeywords', 'My draft');
  save.mockRejectedValue(Error('transport'));
  view.render().submit();
  await settle();
  read.mockResolvedValue({ saved: { ...initial, blockedKeywords: ['different'] } });
  view.render().check();
  await settle();
  expect(view.render().error).toContain('Your choices are retained');
  expect(view.render().value('blockedKeywords')).toBe('My draft');
  expect(view.render().hasSave).toBe(true);
  expect(save).toHaveBeenCalledTimes(1);
});
