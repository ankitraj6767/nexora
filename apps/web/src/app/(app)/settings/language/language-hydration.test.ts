import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
const userId = 'synthetic-owner';
const binding = 'synthetic-binding';
const initial = {
  locale: 'en-IN',
  timezone: 'Asia/Kolkata',
  region: 'IN',
  contentLanguages: ['en'],
  translateAutomatically: false,
};
function mount() {
  const exports: Record<string, unknown> = {};
  const slots: unknown[] = [];
  const effects: (() => unknown)[] = [];
  let i = 0,
    work: Promise<void> | undefined;
  const save = vi.fn(() => Promise.resolve({ ok: true, view: { ...initial, locale: 'hi-IN' } }));
  const mirror = vi.fn(() => Promise.resolve({ ok: true }));
  const reload = vi.fn();
  const contentField = () => null;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useState(initialValue: unknown) {
        const at = i++;
        if (!(at in slots)) slots[at] = initialValue;
        return [
          slots[at],
          (value: unknown) => {
            slots[at] = value;
          },
        ];
      },
      useRef(initialValue: unknown) {
        const at = i++;
        if (!(at in slots)) slots[at] = { current: initialValue };
        return slots[at];
      },
      useEffect(fn: () => unknown) {
        effects.push(fn);
      },
      useTransition() {
        return [
          false,
          (fn: () => Promise<void>) => {
            work = fn();
          },
        ];
      },
    },
    '@/lib/content-languages': {
      sameList: (left: string[], right: string[]) => JSON.stringify(left) === JSON.stringify(right),
    },
    '@/lib/translation': { providerDisplayName: (provider: string) => provider },
    '../preferences-actions': { saveLocalePreferences: save, mirrorOwnedLocale: mirror },
    '@/i18n/client': { useT: () => (key: string) => key },
    '../security/step-up-actions': {
      verifyCurrentStepUpScope: () => Promise.resolve({ ok: true }),
    },
    './ContentLanguagesField': { ContentLanguagesField: contentField },
  };
  const code = ts.transpileModule(
    readFileSync(new URL('./LanguageForm.tsx', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
  ).outputText;
  const load = compileFunction(code, ['exports', 'require', 'window']) as (
    target: typeof exports,
    find: (name: string) => unknown,
    window: unknown,
  ) => void;
  load(
    exports,
    (name) => {
      if (!(name in deps)) throw Error('Unknown dependency ' + name);
      return deps[name];
    },
    { location: { href: 'https://fixture.invalid/settings/language', reload } },
  );
  const component = exports.LanguageForm as typeof import('./LanguageForm').LanguageForm;
  const render = () => {
    i = 0;
    return component({
      initial,
      userId,
      binding,
      languages: [
        { value: 'en-IN', label: 'English' },
        { value: 'hi-IN', label: 'Hindi' },
      ],
      timezones: [{ value: 'Asia/Kolkata', label: 'Kolkata' }],
      contentLanguages: [{ value: 'en', label: 'English' }],
      displayLocale: 'en-IN',
    });
  };
  type Props = {
    id?: string;
    type?: string;
    disabled?: boolean;
    value?: unknown;
    children?: ReactNode;
    onChange?: (event: unknown) => void;
    onSubmit?: (event: unknown) => void;
  };
  function elements(node: ReactNode): ReactElement<Props>[] {
    if (!isValidElement<Props>(node)) return [];
    return [node, ...Children.toArray(node.props.children).flatMap(elements)];
  }
  const find = (id: string) => elements(render()).find((row) => row.props.id === id);
  const saveButton = () =>
    elements(render()).find((row) => row.type === 'button' && row.props.type === 'submit');
  return {
    save,
    mirror,
    reload,
    find,
    saveButton,
    contentField: () => elements(render()).find((row) => row.type === contentField),
    submit: () =>
      elements(render())
        .find((row) => row.type === 'form')
        ?.props.onSubmit?.({ preventDefault: () => undefined }),
    hydrate: () => {
      effects.splice(0).forEach((effect) => effect());
    },
    settle: () => work,
  };
}
it('SSR disables every mutable account-preference control and cannot submit before current owner mounts', () => {
  const t = mount();
  for (const id of ['locale', 'timezone', 'translate-automatically'])
    expect(t.find(id)?.props.disabled).toBe(true);
  expect(t.contentField()?.props.disabled).toBe(true);
  expect(t.saveButton()?.props.disabled).toBe(true);
  t.find('locale')?.props.onChange?.({ target: { value: 'hi-IN' } });
  t.submit();
  expect(t.save).not.toHaveBeenCalled();
});
it('actual mount enables fields; a real dirty locale change keeps the confirmed owner save and mirror sequence', async () => {
  const t = mount();
  t.find('locale');
  t.hydrate();
  expect(t.find('locale')?.props.disabled).toBe(false);
  expect(t.find('timezone')?.props.disabled).toBe(false);
  expect(t.find('translate-automatically')?.props.disabled).toBe(false);
  expect(t.contentField()?.props.disabled).toBe(false);
  expect(t.find('locale')?.props.value).toBe('en-IN');
  expect(t.saveButton()?.props.disabled).toBe(true);
  t.find('locale')?.props.onChange?.({ target: { value: 'hi-IN' } });
  expect(t.find('locale')?.props.value).toBe('hi-IN');
  expect(t.saveButton()?.props.disabled).toBe(false);
  t.submit();
  await t.settle();
  expect(t.save).toHaveBeenCalledExactlyOnceWith(userId, binding, initial, { locale: 'hi-IN' });
  expect(t.mirror).toHaveBeenCalledExactlyOnceWith(userId, binding, 'hi-IN');
  expect(t.reload).toHaveBeenCalledTimes(1);
});
