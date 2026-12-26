import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ActionResult } from '@/lib/action-result';
type Hook = typeof import('./StepUp').useStepUp;
type Props = {
  children?: ReactNode;
  id?: string;
  onClick?: () => void;
  onChange?: (event: { target: { value: string } }) => void;
  onKeyDown?: (event: { key: string; preventDefault: () => void }) => void;
};
const factor = vi.fn(),
  close = vi.fn();
const source = ts.transpileModule(readFileSync(new URL('./StepUp.tsx', import.meta.url), 'utf8'), {
  fileName: 'StepUp.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
type DocumentFixture = { querySelector: () => { close: () => void } };
const load = compileFunction(source, ['exports', 'require', 'document']) as (
  exports: { useStepUp: Hook },
  dependency: (name: string) => unknown,
  document: DocumentFixture,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture() {
  const hooks: unknown[] = [];
  let at = 0;
  const work: Promise<void>[] = [];
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    './step-up-actions': { stepUpWithCode: factor },
    react: {
      useCallback: (callback: unknown) => callback,
      useEffect: () => undefined,
      useTransition: () => [false, (fn: () => Promise<void>) => work.push(fn())],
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
          (v: unknown) => {
            hooks[i] = v;
          },
        ];
      },
    },
  };
  const exports = {} as { useStepUp: Hook };
  load(
    exports,
    (name) => {
      if (!(name in deps)) throw Error(name);
      return deps[name];
    },
    { querySelector: () => ({ close }) },
  );
  const render = () => {
    at = 0;
    const hook = exports.useStepUp();
    const nodes = elements(hook.prompt);
    return {
      guard: hook.guard,
      prompt: hook.prompt,
      input: nodes.find((n) => n.props.id === 'step-up-code')?.props,
      button: (label: string) =>
        nodes.find((n) => n.type === 'button' && n.props.children === label)?.props,
    };
  };
  return { render, settle: () => Promise.all(work) };
}
const needs = { needsStepUp: true, code: 'STEP_UP_REQUIRED' };
beforeEach(() => vi.resetAllMocks());
async function open(f: ReturnType<typeof fixture>, action: () => Promise<ActionResult>) {
  const pending = f.render().guard(action);
  await vi.waitFor(() => expect(f.render().prompt).not.toBeNull());
  f.render().input?.onChange?.({ target: { value: '000000' } });
  return { pending };
}
it('ordinary or nonnative refusal never opens factor prompt or retries', async () => {
  const f = fixture(),
    action = vi.fn().mockResolvedValueOnce({ error: 'Refused', needsStepUp: true, code: 'OTHER' });
  expect(await f.render().guard(action)).toMatchObject({ error: 'Refused' });
  expect(f.render().prompt).toBeNull();
  expect(factor).not.toHaveBeenCalled();
  expect(action).toHaveBeenCalledTimes(1);
});
it('native factor failure keeps prompt; one later confirmed factor retries exact action once even with Enter/button duplicates', async () => {
  const f = fixture(),
    action = vi
      .fn()
      .mockResolvedValueOnce(needs)
      .mockResolvedValueOnce({ success: 'Synthetic receipt' });
  const { pending } = await open(f, action);
  factor
    .mockResolvedValueOnce({ error: 'Invalid factor' })
    .mockResolvedValueOnce({ success: 'Confirmed.' });
  f.render().button('Confirm and apply')?.onClick?.();
  await f.settle();
  expect(f.render().prompt).not.toBeNull();
  expect(action).toHaveBeenCalledTimes(1);
  const controls = f.render();
  controls.button('Confirm and apply')?.onClick?.();
  controls.input?.onKeyDown?.({ key: 'Enter', preventDefault: () => undefined });
  await f.settle();
  expect(await pending).toEqual({ success: 'Synthetic receipt' });
  expect(action).toHaveBeenCalledTimes(2);
  expect(factor).toHaveBeenCalledTimes(2);
  expect(f.render().prompt).toBeNull();
});
it('factor transport rejection settles with no privileged retry', async () => {
  const f = fixture(),
    action = vi.fn().mockResolvedValueOnce(needs);
  const { pending } = await open(f, action);
  factor.mockRejectedValueOnce(new Error('transport'));
  f.render().button('Confirm and apply')?.onClick?.();
  await f.settle();
  const outcome = await pending;
  expect(outcome.actionUnconfirmed).toBe(true);
  expect(outcome.error).toContain('No action was retried');
  expect(action).toHaveBeenCalledTimes(1);
  expect(f.render().prompt).toBeNull();
});
it('accepted factor followed by rejected retry settles instead of hanging and never repeats write', async () => {
  const f = fixture(),
    action = vi.fn().mockResolvedValueOnce(needs).mockRejectedValueOnce(new Error('lost result'));
  const { pending } = await open(f, action);
  factor.mockResolvedValueOnce({ success: 'Confirmed.' });
  const controls = f.render();
  controls.button('Confirm and apply')?.onClick?.();
  controls.input?.onKeyDown?.({ key: 'Enter', preventDefault: () => undefined });
  await f.settle();
  const outcome = await pending;
  expect(outcome.actionUnconfirmed).toBe(true);
  expect(outcome.error).toContain('could not be confirmed');
  expect(action).toHaveBeenCalledTimes(2);
  expect(factor).toHaveBeenCalledTimes(1);
  expect(f.render().prompt).toBeNull();
});
it('cancel before factor settles with no retry', async () => {
  const f = fixture(),
    action = vi.fn().mockResolvedValueOnce(needs);
  const { pending } = await open(f, action);
  f.render().button('Cancel')?.onClick?.();
  expect(await pending).toEqual({ error: 'Cancelled. Nothing was changed.' });
  expect(action).toHaveBeenCalledTimes(1);
  expect(factor).not.toHaveBeenCalled();
});
it('concurrent guard cannot replace the already-confirmed pending action', async () => {
  const f = fixture(),
    action = vi.fn().mockResolvedValueOnce(needs),
    other = vi.fn();
  const { pending } = await open(f, action);
  expect((await f.render().guard(other)).error).toContain('already waiting');
  expect(other).not.toHaveBeenCalled();
  f.render().button('Cancel')?.onClick?.();
  await pending;
});
