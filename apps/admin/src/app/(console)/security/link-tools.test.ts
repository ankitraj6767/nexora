import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import type { LinkReputationEntry } from '@/lib/types';
import type { LinkActionResult } from './actions';
type Components = typeof import('./links/LinkTools');
type Props = {
  children?: ReactNode;
  label?: string;
  disabled?: boolean;
  id?: string;
  value?: string;
  onChange?: (event: { target: { value: string } }) => void;
  onClick?: () => void;
  onConfirm?: () => Promise<void>;
  run?: (note: string) => Promise<LinkActionResult>;
};
const entry: LinkReputationEntry = {
  id: '00000000-0000-4000-8000-000000000001',
  createdBy: '00000000-0000-4000-8000-000000000002',
  domain: 'synthetic.example',
  verdict: 'SUSPICIOUS',
  reason: 'Synthetic entry reason',
  createdAt: '2026-12-25T12:00:00Z',
  updatedAt: '2026-12-25T12:00:00Z',
  expiresAt: '2027-01-01T12:00:00.123456Z',
};
const add = vi.fn(),
  edit = vi.fn(),
  remove = vi.fn(),
  check = vi.fn(),
  read = vi.fn(),
  refresh = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./links/LinkTools.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'LinkTools.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: Partial<Components>,
  dependency: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture(kind: 'add' | 'edit') {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/limits': { JUSTIFICATION_MIN: 10, NOTE_MIN: 3, REASON_MAX: 500 },
    'next/navigation': { useRouter: () => ({ refresh }) },
    '../../Confirm': { ConfirmButton: 'fixture-confirm', Feedback: 'fixture-feedback' },
    '../../NoteAction': { NoteAction: 'fixture-note' },
    '../actions': {
      addLinkEntry: add,
      updateLinkEntry: edit,
      deleteLinkEntry: remove,
      checkLink: check,
      readLinkEntry: read,
    },
    react: {
      useId: () => 'fixture',
      useRef: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = { current: initial };
        return hooks[slot];
      },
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
    },
  };
  const exports = {} as Components;
  load(exports, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  const render = () => {
    at = 0;
    const nodes = elements(
      kind === 'add' ? exports.AddLinkEntry() : exports.EditLinkEntry({ entry }),
    );
    const control = (label: string) =>
      nodes.find(
        (n) =>
          ['fixture-confirm', 'fixture-note'].includes(String(n.type)) && n.props.label === label,
      )?.props;
    const field = (name: string) =>
      nodes.find((n) => n.props.id === `fixture-${name}` && n.props.onChange)?.props;
    const button = (label: string) =>
      nodes.find((n) => n.type === 'button' && n.props.children === label)?.props;
    return { control, field, button };
  };
  return { render };
}
beforeEach(() => vi.resetAllMocks());
it('add lost receipt keeps input, blocks double confirmation, then read only before new decision', async () => {
  const f = fixture('add');
  f
    .render()
    .field('domain')
    ?.onChange?.({ target: { value: entry.domain } });
  f
    .render()
    .field('reason')
    ?.onChange?.({ target: { value: entry.reason } });
  add.mockRejectedValue(new Error('transport'));
  const confirm = f.render().control('Add entry')?.onConfirm;
  await Promise.all([confirm?.(), confirm?.()]);
  expect(add).toHaveBeenCalledTimes(1);
  expect(f.render().field('reason')?.value).toBe(entry.reason);
  expect(f.render().control('Add entry')?.disabled).toBe(true);
  check.mockResolvedValue({
    check: { host: entry.domain, candidates: [entry.domain], verdict: 'NONE' },
  });
  f.render().button('Read current reputation')?.onClick?.();
  await vi.waitFor(() => expect(f.render().control('Add entry')?.disabled).toBe(false));
  expect(check).toHaveBeenCalledExactlyOnceWith(entry.domain);
  expect(add).toHaveBeenCalledTimes(1);
});
it('edit and removal share an in-flight guard; lost edit cannot trigger delete, untouched expiry remains exact', async () => {
  const f = fixture('edit');
  f
    .render()
    .field('reason')
    ?.onChange?.({ target: { value: 'Retained synthetic draft' } });
  edit.mockRejectedValue(new Error('transport'));
  const controls = f.render();
  await Promise.all([
    controls.control('Save entry')?.onConfirm?.(),
    controls.control('Remove entry')?.run?.('Synthetic justification'),
  ]);
  expect(edit).toHaveBeenCalledExactlyOnceWith(
    entry,
    entry.verdict,
    'Retained synthetic draft',
    undefined,
  );
  expect(remove).not.toHaveBeenCalled();
  expect(f.render().control('Remove entry')?.disabled).toBe(true);
  expect(f.render().field('reason')?.value).toBe('Retained synthetic draft');
  read.mockResolvedValue({
    entry: { ...entry, verdict: 'ALLOWED', reason: 'Fresh stored reason' },
  });
  f.render().button('Read current entry')?.onClick?.();
  await vi.waitFor(() => expect(f.render().control('Remove entry')?.disabled).toBe(false));
  expect(read).toHaveBeenCalledExactlyOnceWith(entry);
  expect(f.render().field('reason')?.value).toBe('Retained synthetic draft');
  expect(edit).toHaveBeenCalledTimes(1);
});
