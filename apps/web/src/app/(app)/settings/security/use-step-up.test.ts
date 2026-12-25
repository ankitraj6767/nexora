import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const scope = { userId: '0195cbb9-ec7a-7501-b234-2ed90fd4c210', binding: 'a'.repeat(64) };
const href = 'https://fixture.test/settings/security';
const browser = { location: { href } };
const state = {
  slots: [] as unknown[],
  index: 0,
  completion: undefined as Promise<void> | undefined,
  global: null as symbol | null,
  code: vi.fn(),
  begin: vi.fn(),
  assertion: vi.fn(),
  finish: vi.fn(),
  verify: vi.fn(),
};
const context = {
  scope,
  acquire: (ticket: symbol) => {
    if (state.global) return false;
    state.global = ticket;
    return true;
  },
  release: (ticket: symbol) => {
    if (state.global === ticket) state.global = null;
  },
};
const { outputText } = ts.transpileModule(
  readFileSync(new URL('./useStepUp.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'useStepUp.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);
const deps: Record<string, unknown> = {
  react: {
    useState: (initial: unknown) => {
      const i = state.index++;
      if (!(i in state.slots)) state.slots[i] = initial;
      return [
        state.slots[i],
        (value: unknown) => {
          state.slots[i] = value;
        },
      ];
    },
    useRef: (initial: unknown) => {
      const i = state.index++;
      if (!(i in state.slots)) state.slots[i] = { current: initial };
      return state.slots[i];
    },
    useEffect: () => {},
    useTransition: () => [
      false,
      (task: () => Promise<void>) => {
        state.completion = task();
      },
    ],
    useCallback: (callback: unknown) => callback,
    useMemo: (callback: () => unknown) => callback(),
    createContext: () => ({}),
    useContext: () => context,
    useId: () => 'fixture-id',
  },
  'react/jsx-runtime': jsxRuntime,
  '@/i18n/client': { useT: () => (key: string) => key },
  '@/lib/webauthn-client': {
    webauthnSupported: () => true,
    getAssertion: state.assertion,
    describeWebauthnError: () => 'cancelled',
  },
  './step-up-actions': {
    stepUpWithCode: state.code,
    beginPasskeyStepUp: state.begin,
    finishPasskeyStepUp: state.finish,
    verifyCurrentStepUpScope: state.verify,
  },
};
const compiled: Partial<typeof import('./useStepUp')> = {};
const load = compileFunction(outputText, ['require', 'exports', 'window'], {
  filename: 'useStepUp.tsx',
}) as (
  dependency: (key: string) => unknown,
  exports: typeof compiled,
  window: typeof browser,
) => void;
load(
  (key) => {
    if (!(key in deps)) throw Error('Unexpected dependency ' + key);
    return deps[key];
  },
  compiled,
  browser,
);
const invokeStepUp = compiled.useStepUp!;
const factors = { code: true, passkey: true };
type Props = {
  children?: ReactNode;
  onClick?: () => void;
  onChange?: (event: { target: { value: string } }) => void;
  onKeyDown?: (event: { key: string; preventDefault: () => void }) => void;
};
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function hook(flags = factors) {
  state.index = 0;
  return invokeStepUp(flags);
}
function click(key: string, flags = factors) {
  const button = elements(hook(flags).prompt).find(
    (node) => node.type === 'button' && renderToStaticMarkup(node).includes(key),
  );
  expect(button?.props.onClick).toBeTypeOf('function');
  button?.props.onClick?.();
}
function fill(value: string) {
  const input = elements(hook().prompt).find((node) => node.type === 'input');
  expect(input?.props.onChange).toBeTypeOf('function');
  input?.props.onChange?.({ target: { value } });
}
function enter() {
  const input = elements(hook().prompt).find((node) => node.type === 'input');
  expect(input?.props.onKeyDown).toBeTypeOf('function');
  input?.props.onKeyDown?.({ key: 'Enter', preventDefault: () => {} });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const success = { ok: true, proof: { steppedUpAt: '2026-12-26T00:00:00Z', validForSeconds: 900 } };
const protectedAction = () =>
  vi
    .fn()
    .mockResolvedValueOnce({ ok: false, code: 'STEP_UP_REQUIRED' })
    .mockResolvedValueOnce({ ok: true });
const tick = async () => {
  await Promise.resolve();
  await Promise.resolve();
};
beforeEach(() => {
  state.slots.length = 0;
  state.index = 0;
  state.global = null;
  state.completion = undefined;
  browser.location.href = href;
  for (const fn of [state.code, state.begin, state.assertion, state.finish, state.verify])
    fn.mockReset();
  state.verify.mockResolvedValue({ ok: true });
});

describe('shared step-up prompt', () => {
  it('coalesces duplicate Enter and clicks, and retries the protected action once after exact proof', async () => {
    const action = protectedAction(),
      proof = deferred<typeof success>();
    state.code.mockReturnValue(proof.promise);
    const completion = hook().guard(action);
    await tick();
    expect(action).toHaveBeenCalledTimes(1);
    const unrelated = vi.fn();
    expect(await hook().guard(unrelated)).toMatchObject({ code: 'STEP_UP_BUSY' });
    expect(unrelated).not.toHaveBeenCalled();
    fill('123456');
    enter();
    enter();
    click('security.stepUp.confirm');
    proof.resolve(success);
    await state.completion;
    expect(await completion).toEqual({ ok: true });
    expect(state.code).toHaveBeenCalledExactlyOnceWith(scope.userId, scope.binding, '123456');
    expect(state.verify).toHaveBeenCalledExactlyOnceWith(scope.userId, scope.binding);
    expect(action).toHaveBeenCalledTimes(2);
  });

  it('never runs the protected retry for an unconfirmed or missing proof', async () => {
    const action = protectedAction();
    state.code.mockResolvedValue({ ok: true });
    const completion = hook().guard(action);
    await tick();
    fill('123456');
    click('security.stepUp.confirm');
    await state.completion;
    expect(await completion).toMatchObject({ ok: false, code: 'STEP_UP_PROOF_UNCONFIRMED' });
    expect(action).toHaveBeenCalledTimes(1);
    expect(state.verify).not.toHaveBeenCalled();
    expect(await hook().guard(action)).toMatchObject({ code: 'STEP_UP_PROOF_UNCONFIRMED' });
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('a definite invalid code permits a new explicit attempt, never an automatic replay', async () => {
    const action = protectedAction();
    state.code
      .mockResolvedValueOnce({ ok: false, code: 'OTP_INVALID', error: 'Bad code' })
      .mockResolvedValueOnce(success);
    const completion = hook().guard(action);
    await tick();
    fill('000000');
    click('security.stepUp.confirm');
    await state.completion;
    expect(action).toHaveBeenCalledTimes(1);
    expect(renderToStaticMarkup(hook().prompt)).toContain('Bad code');
    fill('123456');
    click('security.stepUp.confirm');
    await state.completion;
    expect(await completion).toEqual({ ok: true });
    expect(state.code).toHaveBeenCalledTimes(2);
    expect(action).toHaveBeenCalledTimes(2);
  });

  it('does not replay an operation if the session or view changed after proof', async () => {
    const action = protectedAction();
    state.code.mockResolvedValue(success);
    state.verify.mockResolvedValue({ ok: false, code: 'STEP_UP_OWNER_STALE' });
    const completion = hook().guard(action);
    await tick();
    fill('123456');
    click('security.stepUp.confirm');
    await state.completion;
    expect(await completion).toMatchObject({ code: 'STEP_UP_OWNER_STALE' });
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('preserves the no-factor cancellation path without a mutation replay', async () => {
    const action = protectedAction(),
      flags = { code: false, passkey: false };
    const completion = hook(flags).guard(action);
    await tick();
    expect(renderToStaticMarkup(hook(flags).prompt)).toContain('security.stepUp.noFactor');
    click('common.cancel', flags);
    expect(await completion).toMatchObject({ code: 'STEP_UP_CANCELLED' });
    expect(state.code).not.toHaveBeenCalled();
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('passes only the synthetic exact browser challenge through one proof and one retry', async () => {
    const action = protectedAction();
    state.begin.mockResolvedValue({ ok: true, options: { challenge: 'synthetic-challenge' } });
    state.assertion.mockResolvedValue('synthetic assertion');
    state.finish.mockResolvedValue(success);
    const completion = hook().guard(action);
    await tick();
    click('security.stepUp.usePasskey');
    click('security.stepUp.usePasskey');
    await state.completion;
    expect(await completion).toEqual({ ok: true });
    expect(state.begin).toHaveBeenCalledExactlyOnceWith(scope.userId, scope.binding);
    expect(state.finish).toHaveBeenCalledExactlyOnceWith(
      scope.userId,
      scope.binding,
      'synthetic-challenge',
      'synthetic assertion',
    );
    expect(action).toHaveBeenCalledTimes(2);
  });
});
