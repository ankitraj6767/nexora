import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import type { MuteScope, MutedKeywordView } from '@/lib/types';

type Component = typeof import('./MutedWordsManager').MutedWordsManager;
type Result = {
  ok: boolean;
  muted?: MutedKeywordView;
  keywords?: MutedKeywordView[];
  code?: string;
  error?: string;
};
type NodeProps = {
  children?: ReactNode;
  id?: string;
  role?: string;
  value?: string | number;
  disabled?: boolean;
  type?: string;
  onChange?: (event: { target: { value: string } }) => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
};
const row = (keyword: string, scope: MuteScope = 'ALL'): MutedKeywordView => ({
  keyword,
  scope,
  createdAt: '2030-02-03T04:05:00Z',
});

function elements(node: ReactNode): ReactElement<NodeProps>[] {
  if (!isValidElement<NodeProps>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}

const output = ts.transpileModule(
  readFileSync(new URL('./MutedWordsManager.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'MutedWordsManager.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
    },
  },
).outputText;
const load = compileFunction(output, ['exports', 'require']) as (
  exports: { MutedWordsManager: Component },
  dependency: (specifier: string) => unknown,
) => void;

function mount() {
  const slots: unknown[] = [];
  let index = 0;
  let pending: Promise<void> | undefined;
  const muteKeyword =
    vi.fn<
      (
        userId: string,
        binding: string,
        expected: MutedKeywordView[],
        text: string,
        scope: MuteScope,
        days?: number,
      ) => Promise<Result>
    >();
  const unmuteKeyword = vi.fn();
  const verifyCurrentStepUpScope = vi
    .fn<() => Promise<{ ok: boolean }>>()
    .mockResolvedValue({ ok: true });
  const dep: Record<string, unknown> = {
    react: {
      useId: () => 'fixture',
      useState: (initial: unknown) => {
        const at = index++;
        if (!(at in slots)) slots[at] = initial;
        return [
          slots[at],
          (value: unknown) => {
            slots[at] =
              typeof value === 'function'
                ? (value as (prior: unknown) => unknown)(slots[at])
                : value;
          },
        ];
      },
      useRef: (initial: unknown) => {
        const at = index++;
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
    '@/i18n/client': {
      useLocale: () => ({
        t: (key: string, args?: { keyword?: string }) =>
          args?.keyword ? `${key}:${args.keyword}` : key,
        formatLocale: 'en',
      }),
    },
    '@/lib/format': { absoluteTime: (value: string) => value },
    '../safety-actions': { muteKeyword, unmuteKeyword },
    '../security/step-up-actions': { verifyCurrentStepUpScope },
  };
  const compiled = {} as { MutedWordsManager: Component };
  load(compiled, (name) => {
    if (!(name in dep)) throw Error(`Unexpected dependency: ${name}`);
    return dep[name];
  });
  function defer() {
    let resolve!: (value: Result) => void;
    muteKeyword.mockReturnValueOnce(new Promise((settle) => (resolve = settle)));
    return async (result: Result) => {
      resolve({
        ...result,
        ...(result.muted && !result.keywords ? { keywords: [result.muted] } : {}),
      });
      await pending;
    };
  }
  function render() {
    index = 0;
    const nodes = elements(
      compiled.MutedWordsManager({ initial: [], userId: 'owner', binding: 'binding' }),
    );
    const find = (kind: string) => nodes.find(({ props }) => props.id === `fixture-${kind}`)?.props;
    const text = find('keyword');
    const scope = find('scope');
    const days = find('duration');
    const form = nodes.find(({ type }) => type === 'form')?.props;
    const button = nodes.find(({ props }) => props.type === 'submit')?.props;
    return {
      text: text?.value,
      scope: scope?.value,
      days: days?.value,
      error: nodes.find(({ props }) => props.role === 'alert')?.props.children,
      line: (line: string) => nodes.some(({ props }) => props.children === line),
      enter: (value: string) => text?.onChange?.({ target: { value } }),
      chooseScope: (value: MuteScope) => scope?.onChange?.({ target: { value } }),
      chooseDays: (value: string) => days?.onChange?.({ target: { value } }),
      disabled: button?.disabled,
      submit: () => {
        if (button?.disabled || !form?.onSubmit) throw new Error('Cannot add a keyword');
        form.onSubmit({ preventDefault: vi.fn() });
      },
    };
  }
  return { render, defer, muteKeyword, unmuteKeyword, verifyCurrentStepUpScope };
}

describe('muted words confirmation clears only the submitted draft', () => {
  it('keeps the newer keyword entered while the first word was being saved', async () => {
    const form = mount();
    const ack = form.defer();
    form.render().enter('First keyword');
    form.render().submit();
    form.render().enter('Second keyword');
    await ack({ ok: true, muted: row('first keyword') });
    const latest = form.render();
    expect(latest.text).toBe('Second keyword');
    expect(latest.line('settings.mutedWordsPage.added:first keyword')).toBe(true);
    expect(latest.line('first keyword')).toBe(true);
    expect(form.muteKeyword).toHaveBeenCalledExactlyOnceWith(
      'owner',
      'binding',
      [],
      'First keyword',
      'ALL',
      undefined,
    );
    expect(form.unmuteKeyword).not.toHaveBeenCalled();
  });

  it.each([
    { scope: 'FEED' as const, days: '0', expectedDays: undefined },
    { scope: 'ALL' as const, days: '7', expectedDays: 7 },
  ])('retains the same word if the pending edit changed scope or duration (%j)', async (next) => {
    const form = mount();
    const first = form.defer();
    form.render().enter('Draft word');
    form.render().submit();
    form.render().chooseScope(next.scope);
    form.render().chooseDays(next.days);
    await first({ ok: true, muted: row('draft word') });
    const latest = form.render();
    expect(latest.text).toBe('Draft word');
    expect(latest.scope).toBe(next.scope);
    expect(latest.days).toBe(Number(next.days));
    expect(form.muteKeyword).toHaveBeenCalledTimes(1);
    const second = form.defer();
    latest.submit();
    expect(form.muteKeyword).toHaveBeenLastCalledWith(
      'owner',
      'binding',
      [row('draft word')],
      'Draft word',
      next.scope,
      next.expectedDays,
    );
    await second({ ok: true, muted: row('draft word', next.scope) });
    expect(form.render().text).toBe('');
  });

  it('clears a truly unchanged draft only after receiving a real server row', async () => {
    const form = mount();
    const complete = form.defer();
    form.render().enter('Café');
    form.render().submit();
    expect(form.render().text).toBe('Café');
    await complete({ ok: true, muted: row('cafe') });
    const view = form.render();
    expect(view.text).toBe('');
    expect(view.line('settings.mutedWordsPage.added:cafe')).toBe(true);
    expect(view.line('cafe')).toBe(true);
  });

  it('does not clear or add anything on refusal or a missing row', async () => {
    for (const response of [{ ok: false, error: 'Mute refused' }, { ok: true }]) {
      const form = mount();
      const finish = form.defer();
      form.render().enter('Attempted word');
      form.render().submit();
      form.render().enter('Newer draft');
      await finish(response);
      const latest = form.render();
      expect(latest.text).toBe('Newer draft');
      expect(latest.line('settings.mutedWordsPage.empty')).toBe(true);
      expect(latest.error).toBe(response.error ?? 'settings.mutedWordsPage.errors.unconfirmed');
      expect(form.muteKeyword).toHaveBeenCalledExactlyOnceWith(
        'owner',
        'binding',
        [],
        'Attempted word',
        'ALL',
        undefined,
      );
    }
  });
});

it('retires a late receipt when the session changed and refuses to submit again', async () => {
  const form = mount();
  const finish = form.defer();
  form.render().enter('Café');
  form.render().submit();
  form.verifyCurrentStepUpScope.mockResolvedValueOnce({ ok: false });
  await finish({ ok: true, muted: row('cafe') });
  expect(form.render().text).toBe('Café');
  expect(form.render().error).toBe('settings.mutedWordsPage.errors.unconfirmed');
  expect(form.render().disabled).toBe(true);
  expect(form.muteKeyword).toHaveBeenCalledOnce();
});
it('guards repeated dispatch before the pending render is visible', async () => {
  const form = mount();
  const finish = form.defer();
  form.render().enter('Café');
  const current = form.render();
  current.submit();
  current.submit();
  expect(form.muteKeyword).toHaveBeenCalledOnce();
  await finish({ ok: false, code: 'MUTE_REVIEW' });
  expect(form.render().disabled).toBe(true);
});
