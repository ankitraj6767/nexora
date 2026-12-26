import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import * as reviewContext from './review-context';
import type { AppealActionResult } from './actions';
import type { OriginalAppealDecision } from '@/lib/types';

type Props = {
  children?: ReactNode;
  disabled?: boolean;
  role?: string;
  label?: string;
  value?: string;
  onConfirm?: () => Promise<void>;
  onClick?: () => void;
  onChange?: (e: { target: { value: string } }) => void;
  result?: AppealActionResult;
};
const appealId = '00000000-0000-4000-8000-000000000001';
const original: OriginalAppealDecision = {
  caseId: '00000000-0000-4000-8000-000000000002',
  action: 'FEATURE_RESTRICTION',
  policyRule: 'synthetic.policy.rule',
  durationSeconds: 1800,
};
const note = 'A synthetic reply for the appellant';
const assignAppeal = vi.fn(),
  decideAppeal = vi.fn(),
  reload = vi.fn();
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture(canAssign = true) {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/format': format,
    './review-context': reviewContext,
    '../Confirm': { ConfirmButton: 'fixture-confirm', Feedback: 'fixture-feedback' },
    './actions': { assignAppeal, decideAppeal },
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
  const source = ts.transpileModule(
    readFileSync(new URL('./AppealReview.tsx', import.meta.url), 'utf8'),
    {
      fileName: 'AppealReview.tsx',
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  type Component = typeof import('./AppealReview').AppealReview;
  const exports = {} as { AppealReview: Component };
  (
    compileFunction(source, ['exports', 'require', 'window']) as (
      exports: { AppealReview: Component },
      dep: (name: string) => unknown,
      window: { location: { reload: typeof reload } },
    ) => void
  )(
    exports,
    (name) => {
      if (!(name in deps)) throw Error(name);
      return deps[name];
    },
    { location: { reload } },
  );
  return {
    render: () => {
      at = 0;
      const nodes = elements(exports.AppealReview({ appealId, canAssign, original }));
      return {
        assign: nodes.find((n) => n.type === 'fixture-confirm' && n.props.label === 'Assign to me')
          ?.props,
        decide: nodes.find((n) => n.type === 'fixture-confirm' && n.props.label !== 'Assign to me')
          ?.props,
        note: nodes.find((n) => n.type === 'textarea')?.props,
        radio: (value: string) =>
          nodes.find((n) => n.type === 'input' && n.props.value === value)?.props,
        feedback: nodes.find((n) => n.type === 'fixture-feedback')?.props,
        refresh: nodes.find(
          (n) =>
            n.type === 'button' &&
            (n.props.children === 'Refresh appeal queue' ||
              n.props.children === 'Reload appeal queue'),
        )?.props,
        texts: nodes
          .filter((n) => n.type === 'p')
          .map((n) => Children.toArray(n.props.children))
          .flat(),
      };
    },
  };
}
beforeEach(() => vi.resetAllMocks());
it('native assignment receipt leaves decision available without replay/revalidation and hides duplicate assign', async () => {
  const f = fixture();
  assignAppeal.mockResolvedValue({ success: 'Assigned to you. The appeal is now in review.' });
  const click = f.render().assign?.onConfirm;
  await Promise.all([click?.(), click?.()]);
  expect(assignAppeal).toHaveBeenCalledExactlyOnceWith(appealId);
  expect(f.render().assign).toBeUndefined();
  expect(f.render().decide).toBeDefined();
  expect(f.render().refresh).toBeDefined();
  expect(reload).not.toHaveBeenCalled();
});
it('assignment transport loss blocks both operations pending review', async () => {
  const f = fixture();
  f
    .render()
    .radio('UPHELD')
    ?.onChange?.({ target: { value: 'UPHELD' } });
  const assign = f.render().assign?.onConfirm;
  const decide = f.render().decide?.onConfirm;
  assignAppeal.mockRejectedValue(new Error('transport'));
  await Promise.all([assign?.(), decide?.()]);
  expect(assignAppeal).toHaveBeenCalledOnce();
  expect(decideAppeal).not.toHaveBeenCalled();
  expect(f.render().decide).toBeUndefined();
  expect(f.render().feedback?.result?.reloadRequired).toBe(true);
  f.render().refresh?.onClick?.();
  expect(reload).toHaveBeenCalledOnce();
});
it('uncertain appeal decision retains note for explicit readback, never resubmits', async () => {
  const f = fixture(false);
  f
    .render()
    .radio('OVERTURNED')
    ?.onChange?.({ target: { value: 'OVERTURNED' } });
  f.render().note?.onChange?.({ target: { value: note } });
  decideAppeal.mockRejectedValue(new Error('transport'));
  const click = f.render().decide?.onConfirm;
  await Promise.all([click?.(), click?.()]);
  expect(decideAppeal).toHaveBeenCalledExactlyOnceWith(appealId, 'OVERTURNED', note);
  expect(f.render().decide).toBeUndefined();
  expect(f.render().texts).toContain(note);
  expect(f.render().feedback?.result?.reloadRequired).toBe(true);
});
it('exact modified receipt ends review without implying the lesser decision recorded', async () => {
  const f = fixture(false);
  f
    .render()
    .radio('MODIFIED')
    ?.onChange?.({ target: { value: 'MODIFIED' } });
  f.render().note?.onChange?.({ target: { value: note } });
  decideAppeal.mockResolvedValue({
    decided: { appealId, outcome: 'MODIFIED', originalReversed: true },
    success: 'Lesser decision still pending',
  });
  const click = f.render().decide?.onConfirm;
  await Promise.all([click?.(), click?.()]);
  expect(decideAppeal).toHaveBeenCalledExactlyOnceWith(appealId, 'MODIFIED', note);
  expect(f.render().feedback?.result?.success).toBe('Lesser decision still pending');
  expect(f.render().decide).toBeUndefined();
});
