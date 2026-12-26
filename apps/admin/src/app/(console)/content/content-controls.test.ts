import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ActionResult } from '@/lib/action-result';
import * as format from '@/lib/format';

type Props = {
  children?: ReactNode;
  id?: string;
  href?: string;
  disabled?: boolean;
  value?: string;
  onChange?: (e: { target: { value: string } }) => void;
  onSubmit?: (e: { preventDefault: () => void }) => void;
  run?: (note: string) => Promise<ActionResult>;
  result?: ActionResult;
};
const id = '00000000-0000-4000-8000-000000000001';
const caseId = '00000000-0000-4000-8000-000000000002';
const note = 'A synthetic note for this content target';
const reason = 'A synthetic justified content read';
const openCase = vi.fn(),
  readContent = vi.fn();
const opened = { created: true, caseId, contained: false };
const snapshot = { targetType: 'PROFILE', targetId: id };
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture(open: boolean) {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': { default: 'fixture-link' },
    '@/lib/format': format,
    '@/lib/limits': {
      CASE_NOTE_MIN: 10,
      CASE_NOTE_MAX: 1000,
      JUSTIFICATION_MIN: 20,
      REASON_MAX: 500,
    },
    '../NoteAction': { NoteAction: 'fixture-note' },
    '../Confirm': { Feedback: 'fixture-feedback' },
    './SnapshotView': { SnapshotView: 'fixture-snapshot' },
    './actions': { openCase, readContent },
    react: {
      useRef: (value: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = { current: value };
        return hooks[i];
      },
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
    },
  };
  const file = open ? './OpenCaseForm.tsx' : './ContentLookup.tsx';
  const source = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  type Component = (props: {
    targetType: string;
    targetId: string;
    reasons: { reason: string }[];
  }) => ReactNode;
  const exports = {} as Record<string, Component>;
  (
    compileFunction(source, ['exports', 'require']) as (
      exports: Record<string, Component>,
      dep: (name: string) => unknown,
    ) => void
  )(exports, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  return {
    render: () => {
      at = 0;
      const component = exports[open ? 'OpenCaseForm' : 'ContentLookup'];
      if (!component) throw Error('Missing actual component');
      const nodes = elements(
        component({ targetType: 'PROFILE', targetId: id, reasons: [{ reason: 'SPAM' }] }),
      );
      return {
        reason: nodes.find((n) => n.props.id === 'open-case-reason')?.props,
        justification: nodes.find((n) => n.props.id === 'content-justification')?.props,
        submit: nodes.find((n) => n.type === 'form')?.props,
        note: nodes.find((n) => n.type === 'fixture-note')?.props,
        snapshot: nodes.find((n) => n.type === 'fixture-snapshot'),
        feedback: nodes.find((n) => n.type === 'fixture-feedback')?.props,
        link: nodes.find((n) => n.type === 'a' && n.props.href?.startsWith('/content?'))?.props,
        caseLink: nodes.find((n) => n.type === 'fixture-link')?.props,
      };
    },
  };
}
beforeEach(() => vi.resetAllMocks());
it('uncertain case submission keeps confirmation disabled, no duplicate note and read-only target review', async () => {
  const f = fixture(true);
  f.render().reason?.onChange?.({ target: { value: 'SPAM' } });
  openCase.mockRejectedValue(new Error('transport'));
  const submit = f.render().note?.run;
  const outcomes = await Promise.all([submit?.(note), submit?.(note)]);
  expect(openCase).toHaveBeenCalledOnce();
  expect(outcomes[0]).toMatchObject({ actionUnconfirmed: true });
  expect(f.render().note?.disabled).toBe(true);
  expect(f.render().link?.href).toBe(`/content?targetType=PROFILE&targetId=${id}`);
  expect(f.render().caseLink).toBeUndefined();
});
it('confirmed new case permits an explicit later separate note and exposes exact case link', async () => {
  const f = fixture(true);
  f.render().reason?.onChange?.({ target: { value: 'SPAM' } });
  openCase.mockResolvedValue({ opened, success: 'Confirmed' });
  const submit = f.render().note?.run;
  await Promise.all([submit?.(note), submit?.(note)]);
  expect(openCase).toHaveBeenCalledOnce();
  expect(f.render().caseLink?.href).toBe(`/cases/${caseId}`);
  expect(f.render().note?.disabled).toBe(false);
  await f.render().note?.run?.('Another explicit synthetic note');
  expect(openCase).toHaveBeenCalledTimes(2);
});
it('content read rejection retains justification, shows no snapshot or invented audit success', async () => {
  const f = fixture(false);
  f.render().justification?.onChange?.({ target: { value: reason } });
  readContent.mockRejectedValue(new Error('transport'));
  const submit = f.render().submit?.onSubmit;
  const e = { preventDefault: vi.fn() };
  submit?.(e);
  submit?.(e);
  await vi.waitFor(() =>
    expect(f.render().feedback?.result?.error).toContain('may have been audited'),
  );
  expect(readContent).toHaveBeenCalledExactlyOnceWith('PROFILE', id, reason);
  expect(f.render().snapshot).toBeUndefined();
  expect(f.render().justification?.value).toBe(reason);
});
it('exact audited snapshot displays after one explicit read, then clears entered justification', async () => {
  const f = fixture(false);
  f.render().justification?.onChange?.({ target: { value: reason } });
  readContent.mockResolvedValue({ snapshot, success: 'Confirmed' });
  const submit = f.render().submit?.onSubmit;
  const e = { preventDefault: vi.fn() };
  submit?.(e);
  submit?.(e);
  await vi.waitFor(() => expect(f.render().snapshot).toBeDefined());
  expect(readContent).toHaveBeenCalledOnce();
});
