import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import type { FlagView, FlagRule } from '@/lib/types';
import * as ruleHelpers from './rules';
type Props = {
  children?: ReactNode;
  label?: string;
  disabled?: boolean;
  onConfirm?: () => Promise<void>;
  onClick?: () => void;
  id?: string;
  value?: string;
  onChange?: (event: { target: { value: string; checked?: boolean } }) => void;
};
const flag: FlagView = {
  key: 'synthetic.disabled',
  type: 'RELEASE',
  enabled: false,
  rolloutPercent: 0,
  killSwitch: false,
  ruleCount: 1,
  fullyRolledOut: false,
};
const initial: FlagRule[] = [
  { dimension: 'PLATFORM', operator: 'IN', values: ['WEB'], result: false },
];
const note = 'Synthetic disabled flag test reason';
const rollout = vi.fn(),
  save = vi.fn(),
  readFlag = vi.fn(),
  readRules = vi.fn(),
  refresh = vi.fn();
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture(kind: 'rollout' | 'rules') {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/limits': { JUSTIFICATION_MIN: 20, REASON_MAX: 500 },
    '../Confirm': { ConfirmButton: 'fixture-confirm', Feedback: 'fixture-feedback' },
    'next/navigation': { useRouter: () => ({ refresh }) },
    './actions': {
      setRollout: rollout,
      saveRules: save,
      reloadFlag: readFlag,
      reloadFlagRules: readRules,
    },
    './rules': ruleHelpers,
    react: {
      useId: () => 'fixture',
      useRef: (value: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = { current: value };
        return hooks[i];
      },
      useState: (value: unknown) => {
        const i = at++;
        if (!(i in hooks))
          hooks[i] = typeof value === 'function' ? (value as () => unknown)() : value;
        return [
          hooks[i],
          (v: unknown) => {
            hooks[i] = typeof v === 'function' ? (v as (prior: unknown) => unknown)(hooks[i]) : v;
          },
        ];
      },
    },
  };
  const file = kind === 'rollout' ? 'RolloutEditor' : 'RulesEditor';
  const source = ts.transpileModule(
    readFileSync(new URL(`./${file}.tsx`, import.meta.url), 'utf8'),
    {
      fileName: `${file}.tsx`,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  const load = compileFunction(source, ['exports', 'require']) as (
    exports: Record<string, unknown>,
    dependency: (name: string) => unknown,
  ) => void;
  const exports: Record<string, unknown> = {};
  load(exports, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  return {
    render: () => {
      at = 0;
      const node =
        kind === 'rollout'
          ? (exports.RolloutEditor as typeof import('./RolloutEditor').RolloutEditor)({ flag })
          : (exports.RulesEditor as typeof import('./RulesEditor').RulesEditor)({ flag, initial });
      const nodes = elements(node);
      return {
        field: (id: string) => nodes.find((n) => n.props.id === id && n.props.onChange)?.props,
        confirm: nodes.find((n) => n.type === 'fixture-confirm')?.props,
        read: nodes.find(
          (n) =>
            n.type === 'button' &&
            n.props.children ===
              (kind === 'rollout' ? 'Read current flag' : 'Read current targeting rules'),
        )?.props,
      };
    },
  };
}
beforeEach(() => vi.resetAllMocks());
it('ambiguous rollout keeps note and desired percentage, blocks duplicate, reads current flag only', async () => {
  const f = fixture('rollout');
  f
    .render()
    .field('percent-synthetic-disabled')
    ?.onChange?.({ target: { value: '7' } });
  f
    .render()
    .field('note-synthetic-disabled')
    ?.onChange?.({ target: { value: note } });
  rollout.mockRejectedValue(new Error('transport'));
  const action = f.render().confirm?.onConfirm;
  await Promise.all([action?.(), action?.()]);
  expect(rollout).toHaveBeenCalledExactlyOnceWith(flag, false, 7, note);
  expect(f.render().confirm?.disabled).toBe(true);
  expect(f.render().field('note-synthetic-disabled')?.value).toBe(note);
  readFlag.mockResolvedValue({ flag: { ...flag, rolloutPercent: 3 } });
  f.render().read?.onClick?.();
  await vi.waitFor(() => expect(f.render().confirm?.disabled).toBe(false));
  expect(f.render().field('percent-synthetic-disabled')?.value).toBe('7');
  expect(rollout).toHaveBeenCalledTimes(1);
  expect(readFlag).toHaveBeenCalledExactlyOnceWith(flag);
});
it('confirmed disabled rollout updates actual receipt and clears note; second explicit change remains possible', async () => {
  const f = fixture('rollout');
  f
    .render()
    .field('percent-synthetic-disabled')
    ?.onChange?.({ target: { value: '7' } });
  f
    .render()
    .field('note-synthetic-disabled')
    ?.onChange?.({ target: { value: note } });
  rollout.mockResolvedValue({ success: 'Saved', flag: { ...flag, rolloutPercent: 7 } });
  await f.render().confirm?.onConfirm?.();
  expect(f.render().field('percent-synthetic-disabled')?.value).toBe('7');
  expect(f.render().field('note-synthetic-disabled')?.value).toBe('');
  expect(refresh).toHaveBeenCalledTimes(1);
});
it('ambiguous rules keeps typed ordered draft and audit note; read-only current rules never replays write', async () => {
  const f = fixture('rules');
  f
    .render()
    .field('fixture-0-values')
    ?.onChange?.({ target: { value: 'ios, android' } });
  f
    .render()
    .field('fixture-note')
    ?.onChange?.({ target: { value: note } });
  save.mockResolvedValue({ check: true, error: 'Unconfirmed' });
  const action = f.render().confirm?.onConfirm;
  await Promise.all([action?.(), action?.()]);
  expect(save).toHaveBeenCalledExactlyOnceWith(
    flag,
    initial,
    [{ ...initial[0], values: ['ios', 'android'] }],
    note,
  );
  expect(f.render().confirm?.disabled).toBe(true);
  expect(f.render().field('fixture-note')?.value).toBe(note);
  expect(f.render().field('fixture-0-values')?.value).toBe('ios, android');
  readRules.mockResolvedValue({
    flag,
    saved: { flagKey: flag.key, evaluable: true, rules: initial },
  });
  f.render().read?.onClick?.();
  await vi.waitFor(() => expect(f.render().confirm?.disabled).toBe(false));
  expect(readRules).toHaveBeenCalledExactlyOnceWith(flag);
  expect(save).toHaveBeenCalledTimes(1);
  expect(f.render().field('fixture-0-values')?.value).toBe('ios, android');
});
