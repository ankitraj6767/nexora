import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import * as receipt from './archive-receipt';
type Props = {
  children?: ReactNode;
  onClick?: () => void | Promise<void>;
  disabled?: boolean;
  role?: string;
};
const before: receipt.ArchiveSnapshot = {
  postId: '00000000-0000-4000-8000-000000000003',
  authorId: '00000000-0000-4000-8000-000000000001',
  body: 'Synthetic private caption',
  kind: 'TEXT',
  audience: 'PRIVATE',
  createdAt: '2026-12-27T00:00:00Z',
  archivedAt: null,
  mediaIds: [],
};
const archived = { ...before, archivedAt: '2026-12-27T00:01:00Z' };
const change = vi.fn(),
  read = vi.fn(),
  changed = vi.fn();
beforeEach(() => vi.resetAllMocks());
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture(verb: receipt.ArchiveVerb) {
  const hooks: unknown[] = [];
  let at = 0;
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
    './archive-actions': { changeArchive: change, readArchiveCurrent: read },
    './archive-receipt': receipt,
  };
  const source = ts.transpileModule(
    readFileSync(new URL('./ArchiveControls.tsx', import.meta.url), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  const output = {} as { ArchiveControls: typeof import('./ArchiveControls').ArchiveControls };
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
    const nodes = elements(
      output.ArchiveControls({
        target: verb === 'archive' ? before : archived,
        verb,
        onChanged: changed,
      }),
    );
    return {
      nodes,
      button: (label: string) =>
        nodes.find((n) => n.type === 'button' && n.props.children === label)?.props,
      error: nodes.find((n) => n.props.role === 'alert')?.props.children,
    };
  }
  return { render };
}
it('explicit confirmation only; cancel retires captured old handler', async () => {
  const f = fixture('archive');
  await f.render().button('Archive')?.onClick?.();
  const confirm = f.render().button('Confirm archive')?.onClick;
  await f.render().button('Cancel')?.onClick?.();
  await confirm?.();
  expect(change).not.toHaveBeenCalled();
});
it('confirmed restore preserves original audience and only exact selected receipt retires row', async () => {
  const f = fixture('restore');
  await f.render().button('Restore')?.onClick?.();
  expect(
    f
      .render()
      .nodes.some(
        (n) => n.props.children === 'Restore this post to its existing audience (Only me)?',
      ),
  ).toBe(true);
  change.mockResolvedValueOnce({ snapshot: before });
  await f.render().button('Confirm restore')?.onClick?.();
  expect(change).toHaveBeenCalledWith(archived, 'restore');
  expect(changed).toHaveBeenCalledOnce();
});
it('unknown status retains row and blocks stale duplicate handler; exact read-only review retires it', async () => {
  const f = fixture('archive');
  await f.render().button('Archive')?.onClick?.();
  const confirm = f.render().button('Confirm archive')?.onClick;
  change.mockResolvedValueOnce({ check: true, error: 'Unknown', baseline: before });
  await confirm?.();
  await confirm?.();
  expect(change).toHaveBeenCalledOnce();
  expect(changed).not.toHaveBeenCalled();
  read.mockResolvedValueOnce({ snapshot: archived });
  await f.render().button('Check current post')?.onClick?.();
  expect(read).toHaveBeenCalledWith(before.postId);
  expect(changed).toHaveBeenCalledOnce();
  expect(change).toHaveBeenCalledOnce();
});
it('mismatched readback cannot claim restore or replay', async () => {
  const f = fixture('restore');
  await f.render().button('Restore')?.onClick?.();
  change.mockResolvedValueOnce({ check: true, error: 'Unknown', baseline: archived });
  await f.render().button('Confirm restore')?.onClick?.();
  read.mockResolvedValueOnce({ snapshot: { ...before, audience: 'PUBLIC' } });
  await f.render().button('Check current post')?.onClick?.();
  expect(changed).not.toHaveBeenCalled();
  expect(f.render().button('Confirm restore')).toBeUndefined();
  expect(change).toHaveBeenCalledOnce();
});
