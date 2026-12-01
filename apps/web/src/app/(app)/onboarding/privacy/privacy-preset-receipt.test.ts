import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import type { ReactElement } from 'react';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import {
  applyOnboardingPrivacyPreset,
  updatePrivacySettings,
} from '../../settings/settings-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const destination = '/onboarding/notifications';
const origin = 'http://fixture.test/onboarding/privacy';
const update = { 'privacy.profile.visibility': 'FRIENDS' };
const current = {
  'privacy.profile.visibility': 'EVERYONE',
  'privacy.profile.searchability': 'FRIENDS',
  'privacy.profile.suggest_to_others': 'false',
  'privacy.graph.follow_approval_required': 'true',
  'privacy.content.default_post_audience': 'FRIENDS',
};

beforeEach(() => vi.resetAllMocks());

it('saves the exact onboarding changes once without inducing a Flight revalidation', async () => {
  const received = await applyOnboardingPrivacyPreset(update);
  expect(received).toEqual({ ok: true });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/privacy/settings', {
    method: 'PATCH',
    body: { changes: update },
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('keeps settings-screen invalidations unchanged and does not write an empty diff', async () => {
  expect(await updatePrivacySettings(update)).toEqual({ ok: true });
  expect(vi.mocked(revalidatePath).mock.calls).toEqual([['/settings/privacy'], ['/feed']]);
  await expect(updatePrivacySettings({})).resolves.toEqual({ ok: true });
  expect(api).toHaveBeenCalledTimes(1);
  expect(revalidatePath).toHaveBeenCalledTimes(2);
});

it('discloses an API refusal rather than reporting an accepted onboarding update', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Preference refused.' } }, ''),
  );
  await expect(applyOnboardingPrivacyPreset(update)).resolves.toEqual({
    ok: false,
    code: 'FORBIDDEN',
    error: 'Preference refused.',
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});

const output = ts.transpileModule(
  readFileSync(new URL('./PrivacyPresetForm.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'PrivacyPresetForm.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;

type Form = typeof import('./PrivacyPresetForm').PrivacyPresetForm;
type Receipt = Awaited<ReturnType<typeof applyOnboardingPrivacyPreset>>;
type Entry = { type: string; props: Record<string, unknown> };

function fixture() {
  const location = { href: origin, assign: vi.fn() };
  const push = vi.fn();
  let resolve!: (receipt: Receipt) => void;
  const action = vi.fn(() => new Promise<Receipt>((settle) => (resolve = settle)));
  const state: unknown[] = [];
  let cursor = 0;
  let cleanup: (() => void) | undefined;
  let mounted = false;
  const notSet = (key: string) => {
    throw new Error(`Unexpected dependency: ${key}`);
  };
  const deps: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const i = cursor++;
        if (!(i in state)) state[i] = initial;
        return [state[i], (next: unknown) => (state[i] = next)];
      },
      useRef: (initial: unknown) => {
        const i = cursor++;
        if (!(i in state)) state[i] = { current: initial };
        return state[i];
      },
      useEffect: (effect: () => () => void) => {
        if (mounted) return;
        mounted = true;
        cleanup = effect();
      },
      useTransition: () => [false, (fn: () => Promise<void>) => void fn()],
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/navigation': { useRouter: () => ({ push }) },
    '@/i18n/client': { useT: () => (key: string) => key },
    '../../settings/settings-actions': {
      applyOnboardingPrivacyPreset: action,
      updatePrivacySettings: action,
    },
  };
  const exports = {} as { PrivacyPresetForm: Form };
  const load = compileFunction(output, ['exports', 'require', 'window']) as (
    exports: { PrivacyPresetForm: Form },
    require: (specifier: string) => unknown,
    browser: { location: typeof location },
  ) => void;
  load(exports, (key) => (key in deps ? deps[key] : notSet(key)), { location });

  function render() {
    cursor = 0;
    const tree = exports.PrivacyPresetForm({ current });
    const entries: Entry[] = [];
    function visit(node: unknown) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (typeof node !== 'object' || node === null || !('props' in node)) return;
      const element = node as ReactElement<Record<string, unknown>>;
      if (typeof element.type === 'string') {
        entries.push({ type: element.type, props: element.props });
      }
      visit(element.props.children);
    }
    visit(tree);
    return {
      submit: () => {
        const form = entries.find((entry) => entry.type === 'form');
        const preventDefault = vi.fn();
        (form?.props.onSubmit as (event: unknown) => void)({ preventDefault });
        expect(preventDefault).toHaveBeenCalledOnce();
      },
      makePrivate: () => {
        const radio = entries.find(
          (item) => item.type === 'input' && item.props.value === 'private',
        );
        (radio?.props.onChange as () => void)();
      },
      disabled: entries.find((entry) => entry.type === 'button')?.props.disabled,
      alert: entries.find((entry) => entry.props.role === 'alert')?.props.children,
    };
  }
  return {
    render,
    location,
    action,
    push,
    detach: () => cleanup?.(),
    reply: async (receipt: Receipt) => {
      resolve(receipt);
      await Promise.resolve();
    },
  };
}

it('keeps the untouched default preset a no-write link to the next step', () => {
  const f = fixture();
  f.render().submit();
  expect(f.action).not.toHaveBeenCalled();
  expect(f.push).toHaveBeenCalledExactlyOnceWith(destination);
  expect(f.location.assign).not.toHaveBeenCalled();
});

it('blocks double submit and advances the same live document once only after accepted sparse save', async () => {
  const f = fixture();
  f.render().makePrivate();
  const form = f.render();
  form.submit();
  form.submit();
  expect(f.action).toHaveBeenCalledExactlyOnceWith(update);
  expect(f.render().disabled).toBe(true);
  expect(f.location.assign).not.toHaveBeenCalled();
  await f.reply({ ok: true });
  expect(f.location.assign).toHaveBeenCalledExactlyOnceWith(destination);
  expect(f.push).not.toHaveBeenCalled();
});

it('never overrides a moved or unmounted view when its prior submission is acknowledged', async () => {
  for (const move of [
    (f: ReturnType<typeof fixture>) => (f.location.href = origin + '?other=1#different'),
    (f: ReturnType<typeof fixture>) => f.detach(),
  ]) {
    const f = fixture();
    f.render().makePrivate();
    f.render().submit();
    move(f);
    await f.reply({ ok: true });
    expect(f.location.assign).not.toHaveBeenCalled();
    expect(f.push).not.toHaveBeenCalled();
  }
});

it('keeps a definite refusal on the form with a recoverable, visible alert', async () => {
  const f = fixture();
  f.render().makePrivate();
  f.render().submit();
  await f.reply({ ok: false, error: 'Preference refused.' });
  expect(f.render().alert).toBe('Preference refused.');
  expect(f.render().disabled).toBe(false);
  expect(f.location.assign).not.toHaveBeenCalled();
  expect(f.push).not.toHaveBeenCalled();
});
