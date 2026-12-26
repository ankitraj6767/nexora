import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import { updatePrivacySettings as saveSettingsAction } from '../settings-actions';
import { readPrivacyCatalogue } from './privacy-catalogue';

vi.mock('../security/step-up-actions', () => ({
  verifyCurrentStepUpScope: vi.fn(() => Promise.resolve({ ok: true })),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

type Component = typeof import('./PrivacyForm').PrivacyForm;
type Setting = Parameters<Component>[0]['settings'][number];
const suggestions = 'privacy.profile.suggest_to_others';
const search = 'privacy.profile.searchability';
const birthday = 'privacy.profile.birthday_visibility';
const analytics = 'privacy.data.analytics_telemetry';
const row = (key: string, kind: Setting['kind'], value: string): Setting => ({
  key,
  kind,
  value,
  defaultValue: value,
  explicit: false,
});
const bool = (key: string, enabled: boolean) => row(key, 'BOOLEAN', String(enabled));
const level = (key: string, value: string) => row(key, 'LEVEL', value);

const { outputText } = ts.transpileModule(
  readFileSync(new URL('./PrivacyForm.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'PrivacyForm.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
);
const load = compileFunction(outputText, ['exports', 'require', 'window']) as (
  module: { PrivacyForm: Component },
  dependency: (specifier: string) => unknown,
  window: unknown,
) => void;

type Props = {
  children?: ReactNode;
  setting?: Setting;
  value?: string;
  disabled?: boolean;
  onChange?: (value: string) => void;
  onClick?: () => void;
  role?: string;
};

function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}

function mount(actionImpl?: typeof saveSettingsAction, deferMount = false) {
  const slots: unknown[] = [];
  let index = 0;
  let changed = false;
  let pending: Promise<void> | undefined;
  let cleanup: (() => void) | undefined;
  let hydrateEffect: (() => () => void) | undefined;
  const withdrawAnalytics = vi.fn();
  const updatePrivacySettings = vi.fn<
    (
      userId: string,
      binding: string,
      patch: Record<string, string | boolean>,
    ) => Promise<{ ok: boolean; error?: string; code?: string }>
  >(actionImpl ?? (() => Promise.resolve({ ok: true })));
  const dependencies: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const at = index++;
        if (!(at in slots))
          slots[at] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
        return [
          slots[at],
          (value: unknown) => {
            const next =
              typeof value === 'function'
                ? (value as (prior: unknown) => unknown)(slots[at])
                : value;
            if (!Object.is(slots[at], next)) {
              changed = true;
              slots[at] = next;
            }
          },
        ];
      },
      useRef: (initial: unknown) => {
        const at = index++;
        if (!(at in slots)) slots[at] = { current: initial };
        return slots[at];
      },
      useEffect: (effect: () => () => void) => {
        if (deferMount) hydrateEffect ??= effect;
        else cleanup ??= effect();
      },
      useMemo: (derive: () => unknown) => derive(),
      useTransition: () => [
        false,
        (action: () => Promise<void>) => {
          pending = action();
        },
      ],
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/i18n/client': { useT: () => (key: string) => key },
    '@/app/_analytics/AnalyticsProvider': { useAnalytics: () => ({ withdrawAnalytics }) },
    '../settings-actions': { updatePrivacySettings },
    '../security/step-up-actions': {
      verifyCurrentStepUpScope: () => Promise.resolve({ ok: true }),
    },
  };
  const compiled = {} as { PrivacyForm: Component };
  load(
    compiled,
    (key) => {
      if (!(key in dependencies)) throw new Error(`Unexpected dependency: ${key}`);
      return dependencies[key];
    },
    { location: { href: 'https://fixture.test/settings/privacy' } },
  );
  return {
    updatePrivacySettings,
    withdrawAnalytics,
    detach: () => cleanup?.(),
    hydrate: () => {
      cleanup ??= hydrateEffect?.();
    },
    render(settings: Setting[], minor = false) {
      let nodes: ReactElement<Props>[] = [];
      // React immediately discards a render that reconciles local state during render.
      for (let pass = 0; pass < 3; pass++) {
        changed = false;
        index = 0;
        nodes = elements(
          compiled.PrivacyForm({
            userId: 'fixture-owner',
            binding: 'fixture-binding',
            settings,
            minor,
          }),
        );
        if (!changed) break;
      }
      if (changed) throw new Error('Unstable render');
      const setting = (key: string) => {
        const found = nodes.find(({ props }) => props.setting?.key === key);
        if (!found) throw new Error(`Missing setting: ${key}`);
        return found.props;
      };
      const button = nodes.find(({ type }) => type === 'button')?.props;
      if (!button) throw new Error('Missing save button');
      return {
        current: (key: string) => setting(key).value,
        disabled: (key: string) => setting(key).disabled,
        edit: (key: string, value: string) => setting(key).onChange?.(value),
        canSave: !button.disabled,
        error: nodes.find(({ props }) => props.role === 'alert')?.props.children,
        saved: nodes.some(({ props }) => props.children === 'common.saved'),
        rawSubmit: button.onClick,
        submit: async () => {
          if (button.disabled) throw new Error('Save is disabled');
          button.onClick?.();
          await pending;
        },
      };
    },
  };
}

it('SSR native privacy controls and save are disabled until the current owner mounts', async () => {
  const form = mount(undefined, true);
  const current = [bool(suggestions, true), level(search, 'FRIENDS')];
  const ssr = form.render(current);
  expect(ssr.disabled(suggestions)).toBe(true);
  expect(ssr.disabled(search)).toBe(true);
  expect(ssr.canSave).toBe(false);
  ssr.edit(suggestions, 'false');
  ssr.rawSubmit?.();
  expect(form.updatePrivacySettings).not.toHaveBeenCalled();
  expect(form.render(current).current(suggestions)).toBe('true');
  form.hydrate();
  const ready = form.render(current);
  expect(ready.disabled(suggestions)).toBe(false);
  expect(ready.disabled(search)).toBe(false);
  ready.edit(search, 'NO_ONE');
  await form.render(current).submit();
  expect(form.updatePrivacySettings).toHaveBeenCalledExactlyOnceWith(
    'fixture-owner',
    'fixture-binding',
    { [search]: 'NO_ONE' },
  );
});

describe('privacy settings submit a deliberate, current draft only', () => {
  it('shows a new untouched server default without inventing a pending edit', () => {
    const form = mount();
    expect(form.render([bool(suggestions, true)]).current(suggestions)).toBe('true');
    const latest = form.render([bool(suggestions, false)]);
    expect(latest.current(suggestions)).toBe('false');
    expect(latest.canSave).toBe(false);
    expect(form.updatePrivacySettings).not.toHaveBeenCalled();
  });

  it('preserves a deliberate edit but never persists an unrelated refreshed default', async () => {
    const form = mount();
    const first = [bool(suggestions, true), level(search, 'FRIENDS')];
    form.render(first).edit(search, 'NO_ONE');
    const latest = form.render([bool(suggestions, false), level(search, 'FOLLOWERS')]);
    expect(latest.current(search)).toBe('NO_ONE');
    await latest.submit();
    expect(form.updatePrivacySettings).toHaveBeenCalledExactlyOnceWith(
      'fixture-owner',
      'fixture-binding',
      { [search]: 'NO_ONE' },
    );
  });

  it('never includes removed or newly locked draft keys in another save', async () => {
    const form = mount();
    const first = [level(birthday, 'EVERYONE'), bool(analytics, true), level(search, 'FRIENDS')];
    form.render(first).edit(birthday, 'FRIENDS');
    form.render(first).edit(analytics, 'false');
    form.render(first).edit(search, 'NO_ONE');
    const latest = form.render([level(birthday, 'NO_ONE'), level(search, 'FRIENDS')], true);
    expect(latest.current(birthday)).toBe('NO_ONE');
    await latest.submit();
    expect(form.updatePrivacySettings).toHaveBeenCalledExactlyOnceWith(
      'fixture-owner',
      'fixture-binding',
      { [search]: 'NO_ONE' },
    );
  });

  it('does not resurrect draft values after the server confirms them and then changes again', () => {
    const form = mount();
    form.render([bool(suggestions, true)]).edit(suggestions, 'false');
    expect(form.render([bool(suggestions, false)]).canSave).toBe(false);
    const later = form.render([bool(suggestions, true)]);
    expect(later.current(suggestions)).toBe('true');
    expect(later.canSave).toBe(false);
    expect(form.updatePrivacySettings).not.toHaveBeenCalled();
  });

  it('keeps the intentional boolean draft and refusal message after an unsuccessful save', async () => {
    const form = mount();
    const current = [bool(suggestions, true)];
    form.updatePrivacySettings.mockResolvedValueOnce({ ok: false, error: 'Save refused' });
    form.render(current).edit(suggestions, 'false');
    await form.render(current).submit();
    expect(form.updatePrivacySettings).toHaveBeenCalledExactlyOnceWith(
      'fixture-owner',
      'fixture-binding',
      { [suggestions]: false },
    );
    const later = form.render(current);
    expect(later.canSave).toBe(true);
    expect(later.error).toBe('Save refused');
    later.edit(suggestions, 'true');
    expect(form.render(current).canSave).toBe(false);
  });
});

it('uses the existing authoritative viewer to keep the draft mount scoped to one account', async () => {
  type Page = typeof import('./page').default;
  const settings = [bool(suggestions, false)];
  const output = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
    fileName: 'page.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const execute = compileFunction(output, ['exports', 'require']) as (
    exports: { default: Page },
    dependency: (specifier: string) => unknown,
  ) => void;
  let viewer: { kind: 'signed-in'; me: { userId: string } } | { kind: 'expired' } = {
    kind: 'signed-in',
    me: { userId: 'fixture-first' },
  };
  const getViewer = vi.fn(() => Promise.resolve(viewer));
  const api = vi.fn(() => Promise.resolve({ settings, minor: false }));
  const Form = () => null;
  const compiled = {} as { default: Page };
  const dependencies: Record<string, unknown> = {
    'next/link': () => null,
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/i18n/server': { getT: () => Promise.resolve((key: string) => key) },
    '@/lib/api': { api },
    '@/lib/viewer': { getViewer },
    './PrivacyForm': { PrivacyForm: Form },
    '../security/passkey-session': {
      currentPasskeyBinding: (user: string) => Promise.resolve('binding-' + user),
    },
    './privacy-catalogue': { readPrivacyCatalogue },
  };
  execute(compiled, (key) => {
    if (!(key in dependencies)) throw Error(`Unexpected dependency: ${key}`);
    return dependencies[key];
  });
  const mountedKey = async () =>
    elements(await compiled.default()).find(({ type }) => type === Form)?.key;

  const original = await mountedKey();
  expect(original).toContain('fixture-first');
  expect(await mountedKey()).toBe(original);
  viewer = { kind: 'signed-in', me: { userId: 'fixture-second' } };
  const replacement = await mountedKey();
  expect(replacement).toContain('fixture-second');
  expect(replacement).not.toBe(original);
  viewer = { kind: 'expired' };
  expect(await mountedKey()).toBeUndefined();
  getViewer.mockRejectedValueOnce(new Error('Viewer unavailable'));
  await expect(mountedKey()).rejects.toThrow('Viewer unavailable');
  expect(getViewer).toHaveBeenCalledTimes(5);
  expect(api).toHaveBeenCalledTimes(3);
  expect(api).toHaveBeenNthCalledWith(
    1,
    '/api/v1/privacy/settings',
    expect.objectContaining({ expectedStatus: 200, noRetry: true, rejectRedirect: true }),
  );
});

it('keeps the actual settings draft unsaved when the PATCH cannot confirm it', async () => {
  vi.mocked(api)
    .mockReset()
    .mockImplementationOnce((_path, options) => {
      options?.onHeaders?.(new Headers({ 'content-type': 'application/json' }));
      return Promise.resolve({
        minor: false,
        settings: [{ ...bool(suggestions, false), explicit: false }],
      });
    });
  vi.mocked(revalidatePath).mockClear();
  const form = mount(saveSettingsAction);
  const current = [bool(suggestions, true)];
  form.render(current).edit(suggestions, 'false');
  await form.render(current).submit();
  const latest = form.render(current);
  expect(latest.canSave).toBe(false);
  expect(latest.current(suggestions)).toBe('false');
  expect(latest.error).toBe('privacySettings.saveUnconfirmed');
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/privacy/settings', {
    method: 'PATCH',
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
    onHeaders: vi.mocked(api).mock.calls[0]?.[1]?.onHeaders,
    body: { changes: { [suggestions]: false } },
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('never claims a newer unsent privacy edit was covered by an older save receipt', async () => {
  let release: (result: { ok: boolean }) => void = () => {
    throw new Error('Expected a submitted receipt');
  };
  const pending = new Promise<{ ok: boolean }>((resolve) => {
    release = resolve;
  });
  const form = mount(() => pending);
  const first = [bool(suggestions, true), level(search, 'EVERYONE')];
  form.render(first).edit(suggestions, 'false');
  const submission = form.render(first).submit();
  form.render(first).edit(search, 'NO_ONE');
  expect(form.updatePrivacySettings).toHaveBeenCalledExactlyOnceWith(
    'fixture-owner',
    'fixture-binding',
    { [suggestions]: false },
  );
  release({ ok: true });
  await submission;

  const fresh = form.render([bool(suggestions, false), level(search, 'EVERYONE')]);
  expect(fresh.saved).toBe(false);
  expect(fresh.canSave).toBe(true);
  expect(fresh.current(search)).toBe('NO_ONE');
  expect(form.updatePrivacySettings).toHaveBeenCalledTimes(1);
});

it('still confirms a current successful privacy save and preserves a known refusal on the next edit', async () => {
  const form = mount();
  const current = [level(search, 'EVERYONE')];
  form.render(current).edit(search, 'FRIENDS');
  await form.render(current).submit();
  const applied = form.render([level(search, 'FRIENDS')]);
  expect(applied.saved).toBe(true);
  expect(applied.canSave).toBe(false);
  applied.edit(search, 'NO_ONE');
  form.updatePrivacySettings.mockResolvedValueOnce({ ok: false, error: 'Synthetic refusal' });
  await form.render([level(search, 'FRIENDS')]).submit();
  const rejected = form.render([level(search, 'FRIENDS')]);
  expect(rejected.saved).toBe(false);
  expect(rejected.canSave).toBe(true);
  expect(rejected.current(search)).toBe('NO_ONE');
  expect(rejected.error).toBe('Synthetic refusal');
  expect(form.updatePrivacySettings.mock.calls).toEqual([
    ['fixture-owner', 'fixture-binding', { [search]: 'FRIENDS' }],
    ['fixture-owner', 'fixture-binding', { [search]: 'NO_ONE' }],
  ]);
});

it('ignores duplicate synchronous save and a late detached response', async () => {
  let settle!: (result: { ok: boolean }) => void;
  const form = mount(
    () =>
      new Promise((resolve) => {
        settle = resolve;
      }),
  );
  const rows = [bool(suggestions, true)];
  form.render(rows).edit(suggestions, 'false');
  const view = form.render(rows);
  const submit = view.submit();
  view.rawSubmit?.();
  expect(form.updatePrivacySettings).toHaveBeenCalledOnce();
  form.detach();
  settle({ ok: true });
  await submit;
  expect(form.render(rows).saved).toBe(false);
});
it('retains uncertain draft for review but cannot replay until a fresh page', async () => {
  const form = mount();
  const rows = [bool(suggestions, true)];
  form.updatePrivacySettings.mockResolvedValueOnce({
    ok: false,
    code: 'PRIVACY_SAVE_UNCONFIRMED',
    error: 'Review',
  });
  form.render(rows).edit(suggestions, 'false');
  const view = form.render(rows);
  await view.submit();
  view.rawSubmit?.();
  const latest = form.render(rows);
  expect(latest.current(suggestions)).toBe('false');
  expect(latest.canSave).toBe(false);
  expect(form.updatePrivacySettings).toHaveBeenCalledOnce();
});

it('a deliberate analytics opt-out stops the local queue before the action receipt, even when ambiguous', async () => {
  const form = mount();
  form.updatePrivacySettings.mockImplementationOnce(() => {
    expect(form.withdrawAnalytics).toHaveBeenCalledTimes(1);
    return Promise.resolve({ ok: false, code: 'PRIVACY_SAVE_UNCONFIRMED' });
  });
  const current = [bool(analytics, true), level(search, 'FRIENDS')];
  form.render(current).edit(analytics, 'false');
  expect(form.withdrawAnalytics).not.toHaveBeenCalled();
  await form.render(current).submit();
  expect(form.updatePrivacySettings).toHaveBeenCalledExactlyOnceWith(
    'fixture-owner',
    'fixture-binding',
    { [analytics]: false },
  );
  expect(form.withdrawAnalytics).toHaveBeenCalledTimes(1);
  expect(form.render(current).canSave).toBe(false);
});
it('unrelated privacy change or deliberate regrant does not withdraw analytics locally', async () => {
  const form = mount();
  const current = [bool(analytics, false), level(search, 'FRIENDS')];
  form.render(current).edit(search, 'NO_ONE');
  await form.render(current).submit();
  expect(form.withdrawAnalytics).not.toHaveBeenCalled();
  const refreshed = [bool(analytics, false), level(search, 'NO_ONE')];
  form.render(refreshed).edit(analytics, 'true');
  await form.render(refreshed).submit();
  expect(form.withdrawAnalytics).not.toHaveBeenCalled();
});
