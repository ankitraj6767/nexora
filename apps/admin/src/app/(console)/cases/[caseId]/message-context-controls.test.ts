import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import type { ActionResult } from '@/lib/action-result';

type Props = {
  children?: ReactNode;
  label?: string;
  disabled?: boolean;
  onConfirm?: () => Promise<void>;
  onClick?: () => void;
  result?: ActionResult;
};
const caseId = '00000000-0000-4000-8000-000000000001';
const anchorMessageId = '00000000-0000-4000-8000-000000000002';
const subjectId = '00000000-0000-4000-8000-000000000003';
const readCaseMessages = vi.fn(),
  guard = vi.fn();
const receipt = {
  caseId,
  group: false,
  before: 0,
  after: 0,
  windowFrom: '2026-12-24T12:00:00Z',
  windowTo: '2026-12-25T12:05:00Z',
  reportedAt: '2026-12-25T12:05:00Z',
  readAt: '2026-12-25T12:06:00Z',
  messages: [
    {
      messageId: anchorMessageId,
      sender: 'SUBJECT',
      bySubject: true,
      kind: 'TEXT',
      body: 'Synthetic reported text',
      reported: true,
      unsent: false,
      sentAt: '2026-12-25T12:00:00Z',
    },
  ],
};
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture() {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/format': format,
    '@/lib/limits': { JUSTIFICATION_MIN: 20, REASON_MAX: 500 },
    '../../Confirm': { ConfirmButton: 'fixture-confirm', Feedback: 'fixture-feedback' },
    '../../StepUp': { useStepUp: () => ({ guard, prompt: null }) },
    './actions': { readCaseMessages },
    react: {
      useId: () => 'fixture',
      useRef: (v: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = { current: v };
        return hooks[i];
      },
      useState: (v: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = v;
        return [
          hooks[i],
          (next: unknown) => {
            hooks[i] = next;
          },
        ];
      },
    },
  };
  const source = ts.transpileModule(
    readFileSync(new URL('./CaseMessagesReveal.tsx', import.meta.url), 'utf8'),
    {
      fileName: 'CaseMessagesReveal.tsx',
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  type Component = typeof import('./CaseMessagesReveal').CaseMessagesReveal;
  const exports = {} as { CaseMessagesReveal: Component };
  (
    compileFunction(source, ['exports', 'require']) as (
      exports: { CaseMessagesReveal: Component },
      dep: (name: string) => unknown,
    ) => void
  )(exports, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  return {
    render: () => {
      at = 0;
      const nodes = elements(
        exports.CaseMessagesReveal({
          caseId,
          anchorMessageId,
          subjectId,
          subjectHandle: 'synthetic',
        }),
      );
      return {
        confirm: nodes.find((n) => n.type === 'fixture-confirm')?.props,
        feedback: nodes.find((n) => n.type === 'fixture-feedback')?.props,
        hide: nodes.find((n) => n.type === 'button' && n.props.children === 'Hide messages')?.props,
        texts: nodes
          .filter((n) => n.type === 'p')
          .map((n) => Children.toArray(n.props.children))
          .flat(),
      };
    },
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  guard.mockImplementation((action: () => Promise<ActionResult>) => action());
});
it('only explicit confirmed read calls existing factor guard, exact case anchor and subject scope once', async () => {
  const f = fixture();
  expect(readCaseMessages).not.toHaveBeenCalled();
  readCaseMessages.mockResolvedValue({ messages: receipt, success: 'Read and recorded.' });
  const click = f.render().confirm?.onConfirm;
  await Promise.all([click?.(), click?.()]);
  expect(guard).toHaveBeenCalledOnce();
  expect(readCaseMessages).toHaveBeenCalledExactlyOnceWith(
    caseId,
    `Reviewing the reported message on case ${caseId}`,
    { anchorMessageId, subjectId },
  );
  expect(f.render().texts).toContain('Synthetic reported text');
  f.render().hide?.onClick?.();
  expect(f.render().texts).not.toContain('Synthetic reported text');
  expect(readCaseMessages).toHaveBeenCalledOnce();
});
it('uncertain factor/read returns no private context and does not automatically retry', async () => {
  const f = fixture();
  guard.mockResolvedValue({ actionUnconfirmed: true, error: 'Synthetic uncertain check' });
  await f.render().confirm?.onConfirm?.();
  expect(readCaseMessages).not.toHaveBeenCalled();
  expect(f.render().texts).not.toContain('Synthetic reported text');
  expect(f.render().feedback?.result?.error).toContain('Nothing has been displayed');
});
