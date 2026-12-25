import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode, Fragment } from 'react';
import { jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { AppealResult } from './appeal-actions';
type Component = typeof import('./AppealForm').AppealForm;
type P = {
  children?: ReactNode;
  role?: string;
  href?: string;
  disabled?: boolean;
  onClick?: () => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
  type?: string;
};
const compiled = ts.transpileModule(
  readFileSync(new URL('./AppealForm.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(compiled, ['exports', 'require']) as (
  target: { AppealForm: Component },
  require: (id: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<P>[] {
  if (!isValidElement<P>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function mount() {
  const slots: unknown[] = [];
  let hook = 0;
  let pending: Promise<void> | undefined;
  const fileAppeal = vi.fn<() => Promise<AppealResult>>();
  const verifyCurrentStepUpScope = vi
    .fn<() => Promise<{ ok: boolean }>>()
    .mockResolvedValue({ ok: true });
  const dependencies: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const at = hook++;
        if (!(at in slots)) slots[at] = initial;
        return [
          slots[at],
          (value: unknown) => {
            slots[at] = value;
          },
        ];
      },
      useRef: (initial: unknown) => {
        const at = hook++;
        if (!(at in slots)) slots[at] = { current: initial };
        return slots[at];
      },
      useTransition: () => [
        Boolean(pending),
        (action: () => Promise<void>) => {
          pending = action().finally(() => {
            pending = undefined;
          });
        },
      ],
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/format': { absoluteTime: (value: string) => value },
    '@/i18n/client': {
      useT: () => (key: string, values?: { date: string }) =>
        values ? key + ':' + values.date : key,
    },
    './appeal-actions': { fileAppeal },
    '../security/step-up-actions': { verifyCurrentStepUpScope },
  };
  const exports = {} as { AppealForm: Component };
  load(exports, (id) => {
    if (!(id in dependencies)) throw Error('Unexpected dependency ' + id);
    return dependencies[id];
  });
  function render() {
    hook = 0;
    const nodes = elements(
      exports.AppealForm({
        userId: 'owner',
        binding: 'binding',
        enforcementId: 'notice',
        decisionId: 'decision',
      }),
    );
    return {
      open: () =>
        nodes.find((node) => node.props.children === 'standing.appealButton')?.props.onClick?.(),
      submit: () =>
        nodes.find((node) => node.type === 'form')?.props.onSubmit?.({ preventDefault: () => {} }),
      error: nodes.find((node) => node.props.role === 'alert')?.props.children,
      status: nodes.find((node) => node.props.role === 'status')?.props.children,
      review: nodes.some((node) => node.props.href === '/settings/standing'),
      submitDisabled: nodes.find((node) => node.props.type === 'submit')?.props.disabled,
    };
  }
  render().open();
  return { render, finish: () => pending, fileAppeal, verifyCurrentStepUpScope };
}
const confirmed = {
  ok: true,
  appealId: 'fixture-appeal',
  decisionId: 'decision',
  slaDeadline: '2027-01-01T09:00:00Z',
};
it('gates two simultaneous submissions and acknowledges only the exact own receipt', async () => {
  const form = mount();
  let finish!: (value: AppealResult) => void;
  form.fileAppeal.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const current = form.render();
  current.submit();
  current.submit();
  expect(form.fileAppeal).toHaveBeenCalledOnce();
  finish(confirmed);
  await form.finish();
  expect(form.render().status).toBe('standing.sentBy:' + confirmed.slaDeadline);
  expect(form.render().review).toBe(true);
  expect(form.verifyCurrentStepUpScope).toHaveBeenCalledOnce();
});
it('retires an ambiguous outcome and refuses replay before explicit current-status review', async () => {
  const form = mount();
  form.fileAppeal.mockResolvedValueOnce({ ok: false, code: 'APPEAL_REVIEW' });
  form.render().submit();
  await form.finish();
  expect(form.render()).toMatchObject({
    error: 'standing.sendUnconfirmed',
    review: true,
    submitDisabled: true,
  });
  form.render().submit();
  expect(form.fileAppeal).toHaveBeenCalledOnce();
});
it('does not show a foreign/retired own-session receipt after dispatch', async () => {
  const form = mount();
  form.fileAppeal.mockResolvedValueOnce(confirmed);
  form.verifyCurrentStepUpScope.mockResolvedValueOnce({ ok: false });
  form.render().submit();
  await form.finish();
  expect(form.render().status).toBeUndefined();
  expect(form.render()).toMatchObject({
    error: 'standing.sendUnconfirmed',
    review: true,
    submitDisabled: true,
  });
});
