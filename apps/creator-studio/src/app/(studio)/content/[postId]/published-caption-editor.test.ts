import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import * as receipt from './published-caption-receipt';

type Props = {
  children?: ReactNode;
  value?: string;
  disabled?: boolean;
  role?: string;
  onClick?: () => void | Promise<void>;
  onChange?: (event: { target: { value: string } }) => void;
};
const initial: receipt.PublishedCaption = {
  postId: '00000000-0000-4000-8000-000000000003',
  authorId: '00000000-0000-4000-8000-000000000001',
  kind: 'TEXT',
  body: 'Synthetic original',
  audience: 'PRIVATE',
  mediaIds: [],
  createdAt: '2026-12-27T00:00:00Z',
  editedAt: null,
  maxChars: 300,
  editable: true,
};
const edited = { ...initial, body: 'Synthetic edited', editedAt: '2026-12-27T00:01:00Z' };
const edit = vi.fn(),
  read = vi.fn();
beforeEach(() => vi.resetAllMocks());
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture() {
  let at = 0;
  const hooks: unknown[] = [];
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useState: (value: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = value;
        return [
          hooks[i],
          (next: unknown) => {
            hooks[i] = next;
          },
        ];
      },
      useRef: (value: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = { current: value };
        return hooks[i];
      },
      useEffect: () => undefined,
    },
    './published-caption-actions': { editPublishedCaption: edit, readPublishedCaption: read },
    './published-caption-receipt': receipt,
  };
  const source = ts.transpileModule(
    readFileSync(new URL('./PublishedCaptionEditor.tsx', import.meta.url), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  const output = {} as {
    PublishedCaptionEditor: typeof import('./PublishedCaptionEditor').PublishedCaptionEditor;
  };
  (
    compileFunction(source, ['exports', 'require']) as (
      out: object,
      requires: (name: string) => unknown,
    ) => void
  )(output, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  function render() {
    at = 0;
    const nodes = elements(output.PublishedCaptionEditor({ initial }));
    const button = (label: string) =>
      nodes.find((n) => n.type === 'button' && n.props.children === label)?.props;
    return {
      nodes,
      button,
      enter: (value: string) =>
        nodes.find((n) => n.type === 'textarea')?.props.onChange?.({ target: { value } }),
      draft: nodes.find((n) => n.type === 'textarea')?.props.value,
      status: nodes.find((n) => n.props.role === 'status')?.props.children,
      error: nodes.find((n) => n.props.role === 'alert')?.props.children,
    };
  }
  return { render };
}
it('exact native independent receipt updates the displayed body and edited marker', async () => {
  const f = fixture();
  await f.render().button('Edit caption')?.onClick?.();
  f.render().enter('Synthetic edited');
  edit.mockResolvedValueOnce({ snapshot: edited });
  await f.render().button('Save caption')?.onClick?.();
  expect(edit).toHaveBeenCalledWith(initial, 'Synthetic edited');
  const r = f.render();
  expect(r.status).toBe('Caption saved.');
  expect(r.nodes.some((n) => n.props.children === 'Synthetic edited')).toBe(true);
  expect(r.nodes.some((n) => n.props.children === 'Edited')).toBe(true);
});
it('unknown preserves draft, blocks even stale handler and allows only read-only review', async () => {
  const f = fixture();
  await f.render().button('Edit caption')?.onClick?.();
  f.render().enter('Synthetic edited');
  const submit = f.render().button('Save caption')?.onClick;
  edit.mockResolvedValueOnce({ error: 'Unknown', check: true });
  await submit?.();
  await submit?.();
  expect(edit).toHaveBeenCalledOnce();
  expect(f.render().draft).toBe('Synthetic edited');
  expect(f.render().button('Save caption')).toBeUndefined();
  read.mockResolvedValueOnce({ snapshot: edited });
  await f.render().button('Check current caption')?.onClick?.();
  expect(read).toHaveBeenCalledWith(initial.postId);
  expect(f.render().status).toBe('The current caption matches your draft.');
  expect(edit).toHaveBeenCalledOnce();
});
it('different current caption never discards retained draft or replays', async () => {
  const f = fixture();
  await f.render().button('Edit caption')?.onClick?.();
  f.render().enter('Synthetic edited');
  edit.mockResolvedValueOnce({ error: 'Unknown', check: true });
  await f.render().button('Save caption')?.onClick?.();
  read.mockResolvedValueOnce({ snapshot: { ...edited, body: 'Different current caption' } });
  await f.render().button('Check current caption')?.onClick?.();
  expect(f.render().draft).toBe('Synthetic edited');
  expect(f.render().error).toContain('A different caption is now saved');
  expect(f.render().button('Save caption')).toBeUndefined();
  expect(edit).toHaveBeenCalledOnce();
});
it('exact previous current body and unchanged context permit explicit retry only', async () => {
  const f = fixture();
  await f.render().button('Edit caption')?.onClick?.();
  f.render().enter('Synthetic edited');
  edit.mockResolvedValueOnce({ error: 'Unknown', check: true });
  await f.render().button('Save caption')?.onClick?.();
  read.mockResolvedValueOnce({ snapshot: initial });
  await f.render().button('Check current caption')?.onClick?.();
  expect(f.render().draft).toBe('Synthetic edited');
  expect(f.render().button('Save caption')?.disabled).toBe(false);
  expect(edit).toHaveBeenCalledOnce();
});
