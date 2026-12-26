import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';

function mount() {
  const exports: Record<string, unknown> = {};
  const slots: unknown[] = [];
  const effects: (() => unknown)[] = [];
  const submit = vi.fn();
  let i = 0;
  const props = {
    userId: 'synthetic-owner',
    binding: 'synthetic-binding',
    handle: 'fixture',
    displayName: 'Fixture',
    bio: 'Existing profile',
    pronouns: 'they/them',
    locationText: 'Pune',
    links: [{ url: 'https://example.invalid/one', label: 'First' }],
    workplace: 'Work',
    education: 'School',
    birthdayVisibility: 'FRIENDS',
    showBirthYear: false,
    minor: false,
  };
  const linksEditor = () => null;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useActionState: () => [{ ok: true }, submit],
      useState(initial: unknown) {
        const at = i++;
        if (!(at in slots))
          slots[at] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
        return [
          slots[at],
          (value: unknown) => {
            slots[at] =
              typeof value === 'function' ? (value as (old: unknown) => unknown)(slots[at]) : value;
          },
        ];
      },
      useRef(initial: unknown) {
        const at = i++;
        if (!(at in slots)) slots[at] = { current: initial };
        return slots[at];
      },
      useEffect(fn: () => unknown) {
        effects.push(fn);
      },
    },
    'react-dom': { useFormStatus: () => ({ pending: false }) },
    'next/link': { default: () => null },
    '@/i18n/client': { useT: () => (key: string) => key },
    '../settings-actions': { updateProfile: submit },
    './ProfileLinksEditor': { ProfileLinksEditor: linksEditor, linksSubmittable: () => true },
    '@/lib/profile-links': { linksToSave: (value: unknown) => value },
    '../security/step-up-actions': {
      verifyCurrentStepUpScope: () => Promise.resolve({ ok: true }),
    },
  };
  const code = ts.transpileModule(
    readFileSync(new URL('./ProfileForm.tsx', import.meta.url), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        target: ts.ScriptTarget.ES2022,
      },
    },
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
    { location: { reload: vi.fn() } },
  );
  const render = () => {
    i = 0;
    return (exports.ProfileForm as typeof import('./ProfileForm').ProfileForm)(props);
  };
  type Props = {
    id?: string;
    name?: string;
    type?: string;
    disabled?: boolean;
    value?: unknown;
    ready?: boolean;
    children?: ReactNode;
    onSubmit?: (event: { preventDefault: () => void }) => void;
  };
  function elements(node: ReactNode): ReactElement<Props>[] {
    if (!isValidElement<Props>(node)) return [];
    return [node, ...Children.toArray(node.props.children).flatMap(elements)];
  }
  return {
    gate: () => elements(render()).find((row) => row.type === 'fieldset'),
    inside: () => elements(elements(render()).find((row) => row.type === 'fieldset')),
    outside: () => elements(render()),
    saveControl: () =>
      elements(render()).find(
        (row) => typeof row.type === 'function' && row.type.name === 'ProfileSaveControls',
      ),
    hydrate: () => effects.splice(0).forEach((fn) => fn()),
    submit: () => {
      const preventDefault = vi.fn();
      elements(render())
        .find((row) => row.type === 'form')
        ?.props.onSubmit?.({ preventDefault });
      return preventDefault;
    },
    linksEditor,
  };
}
it('all ordinary profile fields including nested link editor are in the disabled SSR gate and submit is retired until mount', () => {
  const t = mount();
  expect(t.gate()?.props.disabled).toBe(true);
  for (const id of [
    'displayName',
    'bio',
    'pronouns',
    'locationText',
    'workplace',
    'education',
    'birthdayVisibility',
    'showBirthYear',
  ])
    expect(t.inside().find((row) => row.props.id === id)).toBeDefined();
  expect(t.inside().find((row) => row.type === t.linksEditor)).toBeDefined();
  expect(t.outside().find((row) => row.props.name === 'expectedProfileBinding')?.props.value).toBe(
    'synthetic-binding',
  );
  expect(t.saveControl()?.props.ready).toBe(false);
  expect(t.submit()).toHaveBeenCalledTimes(1);
  t.hydrate();
  expect(t.gate()?.props.disabled).toBe(false);
  expect(t.saveControl()?.props.ready).toBe(true);
  expect(t.submit()).not.toHaveBeenCalled();
  // The existing synchronous submit lock remains active after the first allowed submission.
  expect(t.submit()).toHaveBeenCalledTimes(1);
});
