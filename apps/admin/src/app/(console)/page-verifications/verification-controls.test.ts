import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';

type Component = typeof import('./VerificationControls').DecideVerification;
type Props = {
  children?: ReactNode;
  label?: string;
  role?: string;
  id?: string;
  onConfirm?: () => Promise<void>;
  onChange?: (event: { target: { value: string } }) => void;
  result?: { success?: string; error?: string };
};
const target = {
  requestId: '00000000-0000-4000-8000-000000000001',
  pageId: '00000000-0000-4000-8000-000000000002',
  requestedBy: '00000000-0000-4000-8000-000000000003',
  createdAt: '2026-12-01T00:00:00Z',
};
const decide = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./VerificationControls.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'VerificationControls.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { DecideVerification: Component },
  dependency: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture() {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/limits': { JUSTIFICATION_MIN: 20, REASON_MAX: 1000 },
    '../Confirm': { ConfirmButton: 'fixture-confirm', Feedback: 'fixture-feedback' },
    './actions': { decideVerification: decide },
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
  const compiled = {} as { DecideVerification: Component };
  load(compiled, (name) => {
    if (!(name in deps)) throw new Error(name);
    return deps[name];
  });
  function render() {
    at = 0;
    const nodes = elements(compiled.DecideVerification({ target, pageName: 'Synthetic' }));
    return {
      type: (field: string, value: string) =>
        nodes
          .find((n) => n.props.id === `${field}-${target.requestId}`)
          ?.props.onChange?.({ target: { value } }),
      confirm: (label: string) => {
        const fn = nodes.find((n) => n.type === 'fixture-confirm' && n.props.label === label)?.props
          .onConfirm;
        if (!fn) throw new Error(label);
        return fn();
      },
      hasConfirm: (label: string) =>
        nodes.some((n) => n.type === 'fixture-confirm' && n.props.label === label),
      result: nodes.find((n) => n.type === 'fixture-feedback')?.props.result,
      hasText: (value: string) => nodes.some((n) => n.props.children === value),
    };
  }
  return { render };
}
beforeEach(() => vi.resetAllMocks());
it('only one explicit confirmed staff decision reaches API; separate note and audit inputs', async () => {
  const view = fixture();
  view.render().type('vnote', 'Requester text');
  view.render().type('vjust', 'Synthetic separate internal audit text');
  expect(decide).not.toHaveBeenCalled();
  decide.mockResolvedValue({ decided: { id: target.requestId }, success: 'Rejected.' });
  const same = view.render();
  await Promise.all([same.confirm('Reject'), same.confirm('Approve')]);
  expect(decide).toHaveBeenCalledExactlyOnceWith(
    target,
    false,
    'Requester text',
    'Synthetic separate internal audit text',
  );
  expect(view.render().result?.success).toBe('Rejected.');
  expect(view.render().hasConfirm('Approve')).toBe(false);
});
it('ambiguous transport locks both staff choices until explicit read-only queue refresh', async () => {
  const view = fixture();
  view.render().type('vnote', 'Requester note');
  view.render().type('vjust', 'Synthetic separate internal audit text');
  decide.mockRejectedValue(Error('transport'));
  await view.render().confirm('Reject');
  expect(view.render().result?.error).toContain('could not be confirmed');
  expect(view.render().result?.success).toBeUndefined();
  expect(view.render().hasConfirm('Approve')).toBe(false);
  expect(view.render().hasConfirm('Reject')).toBe(false);
  expect(view.render().hasText('Check current queue')).toBe(true);
  expect(decide).toHaveBeenCalledTimes(1);
});
