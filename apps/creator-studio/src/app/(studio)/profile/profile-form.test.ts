import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import * as receipts from './profile-text-receipt';
type Component = typeof import('./ProfileForm').ProfileForm;
type Props = {
  children?: ReactNode;
  name?: string;
  role?: string;
  type?: string;
  value?: string;
  disabled?: boolean;
  onClick?: () => void;
  onChange?: (event: { target: { value: string } }) => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
};
const userId = '00000000-0000-4000-8000-000000000001';
const profile = receipts.profileText({
  userId,
  isSelf: true,
  displayName: 'Name',
  bio: 'Before',
  links: [],
})!;
const save = vi.fn();
const read = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./ProfileForm.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'ProfileForm.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { ProfileForm: Component },
  require: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
function fixture() {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    './actions': { updateProfile: save, readProfileText: read },
    './profile-text-receipt': receipts,
    react: {
      useState: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = initial;
        return [
          hooks[slot],
          (value: unknown) => {
            hooks[slot] = value;
          },
        ];
      },
      useRef: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = { current: initial };
        return hooks[slot];
      },
    },
  };
  const compiled = {} as { ProfileForm: Component };
  load(compiled, (name) => {
    if (!(name in deps)) throw new Error(name);
    return deps[name];
  });
  function render() {
    at = 0;
    const nodes = elements(compiled.ProfileForm({ profile }));
    return {
      type: (name: string, value: string) =>
        nodes.find((n) => n.props.name === name)?.props.onChange?.({ target: { value } }),
      value: (name: string) => nodes.find((n) => n.props.name === name)?.props.value,
      submit: () => {
        const fn = nodes.find((n) => n.type === 'form')?.props.onSubmit;
        if (!fn) throw new Error('form');
        fn({ preventDefault: () => {} });
      },
      check: () => {
        const fn = nodes.find(
          (n) => n.type === 'button' && n.props.children === 'Check current profile',
        )?.props.onClick;
        if (!fn) throw new Error('check');
        fn();
      },
      status: nodes.find((n) => n.props.role === 'status')?.props.children,
      error: nodes.find((n) => n.props.role === 'alert')?.props.children,
      hasSave: nodes.some((n) => n.type === 'button' && n.props.children === 'Save profile'),
    };
  }
  return { render };
}
beforeEach(() => vi.resetAllMocks());
it('retains draft through ambiguous write; blocks repeat, confirms exact current profile with distinct read', async () => {
  const view = fixture();
  view.render().type('bio', 'New bio');
  save.mockResolvedValue({ check: true, error: 'Unknown' });
  const form = view.render();
  form.submit();
  form.submit();
  await settle();
  expect(save).toHaveBeenCalledTimes(1);
  expect(view.render().value('bio')).toBe('New bio');
  expect(view.render().hasSave).toBe(false);
  read.mockResolvedValue({ saved: { ...profile, values: { ...profile.values, bio: 'New bio' } } });
  view.render().check();
  await settle();
  expect(view.render().status).toBe('Profile saved.');
  expect(read).toHaveBeenCalledExactlyOnceWith(userId);
  expect(save).toHaveBeenCalledTimes(1);
});
it('readback mismatch retains dirty fields but refreshes unaffected profile values', async () => {
  const view = fixture();
  view.render().type('bio', 'Draft');
  save.mockRejectedValue(Error('transport'));
  view.render().submit();
  await settle();
  read.mockResolvedValue({
    saved: {
      ...profile,
      values: { ...profile.values, displayName: 'Renamed remotely', bio: 'Changed remotely' },
    },
  });
  view.render().check();
  await settle();
  expect(view.render().error).toContain('Your edits are retained');
  expect(view.render().value('bio')).toBe('Draft');
  expect(view.render().value('displayName')).toBe('Renamed remotely');
  expect(view.render().hasSave).toBe(true);
  expect(save).toHaveBeenCalledTimes(1);
});

it('wrong-account save and readback preserve original draft and explicit review without replay', async () => {
  const view = fixture();
  const other = {
    ...profile,
    userId: '00000000-0000-4000-8000-000000000002',
    values: { ...profile.values, bio: 'Other profile' },
  };
  view.render().type('bio', 'Original draft');
  save.mockResolvedValue({ saved: other });
  view.render().submit();
  await settle();
  expect(view.render().status).not.toBe('Profile saved.');
  expect(view.render().value('bio')).toBe('Original draft');
  expect(view.render().hasSave).toBe(false);
  read.mockResolvedValue({ saved: other });
  view.render().check();
  await settle();
  expect(read).toHaveBeenCalledExactlyOnceWith(userId);
  expect(view.render().value('bio')).toBe('Original draft');
  expect(view.render().hasSave).toBe(false);
  expect(save).toHaveBeenCalledTimes(1);
});
