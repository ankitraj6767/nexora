import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import * as receipt from './presentation-receipt';
const owner = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000002';
const base: receipt.CommunityPresentation = {
  id,
  ownerId: owner,
  slug: 'fixture',
  values: { name: 'Fixture community', description: 'Before', category: 'Work' },
};
const update = vi.fn(),
  read = vi.fn();
type Props = {
  children?: ReactNode;
  name?: string;
  value?: string;
  role?: string;
  disabled?: boolean;
  onClick?: () => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
  onChange?: (event: { target: { value: string } }) => void;
};
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
const source = ts.transpileModule(
  readFileSync(new URL('./CommunityPresentationForm.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'CommunityPresentationForm.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
function fixture(community = base) {
  const hooks: unknown[] = [];
  let index = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    './presentation-receipt': receipt,
    './presentation-actions': { readPresentation: read, updatePresentation: update },
    react: {
      useState: (initial: unknown) => {
        const slot = index++;
        if (!(slot in hooks)) hooks[slot] = initial;
        return [
          hooks[slot],
          (value: unknown) => {
            hooks[slot] = value;
          },
        ];
      },
      useRef: (initial: unknown) => {
        const slot = index++;
        if (!(slot in hooks)) hooks[slot] = { current: initial };
        return hooks[slot];
      },
    },
  };
  const exports = {} as typeof import('./CommunityPresentationForm');
  const load = compileFunction(source, ['exports', 'require']) as (
    exports: typeof import('./CommunityPresentationForm'),
    require: (name: string) => unknown,
  ) => void;
  load(exports, (name: string) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  function render() {
    index = 0;
    const nodes = elements(exports.CommunityPresentationForm({ community }));
    return {
      value: (name: string) => nodes.find((n) => n.props.name === name)?.props.value,
      disabled: (name: string) => nodes.find((n) => n.props.name === name)?.props.disabled,
      set: (name: string, value: string) =>
        nodes.find((n) => n.props.name === name)?.props.onChange?.({ target: { value } }),
      submit: () =>
        nodes.find((n) => n.type === 'form')?.props.onSubmit?.({ preventDefault: () => {} }),
      click: (label: string) =>
        nodes.find((n) => n.type === 'button' && n.props.children === label)?.props.onClick?.(),
      has: (label: string) => nodes.some((n) => n.type === 'button' && n.props.children === label),
      status: nodes.find((n) => n.props.role === 'status')?.props.children,
      error: nodes.find((n) => n.props.role === 'alert')?.props.children,
    };
  }
  return { render };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
beforeEach(() => vi.resetAllMocks());
it('owner presentation controls retain draft after ambiguous save and check current details without retry', async () => {
  const f = fixture();
  expect(f.render().value('name')).toBe(base.values.name);
  f.render().set('description', 'Edited');
  f.render().set('category', '');
  update.mockRejectedValue(Error('transport'));
  const form = f.render();
  form.submit();
  form.submit();
  await settle();
  expect(update).toHaveBeenCalledExactlyOnceWith(base, {
    ...base.values,
    description: 'Edited',
    category: '',
  });
  expect(f.render().disabled('description')).toBe(true);
  expect(f.render().has('Save details')).toBe(false);
  read.mockResolvedValue({
    saved: { ...base, values: { name: 'Current name', description: 'Other', category: 'Work' } },
  });
  f.render().click('Check current details');
  await settle();
  expect(read).toHaveBeenCalledExactlyOnceWith(base);
  expect(update).toHaveBeenCalledTimes(1);
  expect(f.render().value('name')).toBe('Current name');
  expect(f.render().value('description')).toBe('Edited');
  expect(f.render().value('category')).toBe('');
  expect(f.render().error).toContain('retained');
  const latest = {
    ...base,
    values: { name: 'Current name', description: 'Other', category: 'Work' },
  };
  update.mockResolvedValue({
    saved: { ...latest, values: { ...latest.values, description: 'Edited', category: '' } },
  });
  f.render().submit();
  await settle();
  expect(update).toHaveBeenLastCalledWith(latest, {
    ...latest.values,
    description: 'Edited',
    category: '',
  });
  expect(f.render().status).toBe('Community details saved.');
});
it('read-only review recognizes exact changed receipt and never auto-replays', async () => {
  const f = fixture();
  f.render().set('name', 'Edited');
  update.mockResolvedValue({ check: true, error: 'Unknown' });
  f.render().submit();
  await settle();
  read.mockResolvedValue({ saved: { ...base, values: { ...base.values, name: 'Edited' } } });
  f.render().click('Check current details');
  await settle();
  expect(f.render().status).toBe('Community details saved.');
  expect(update).toHaveBeenCalledTimes(1);
});

it('native nonbreaking-only current name stays exact in the owner form on unrelated save', async () => {
  const native = { ...base, values: { ...base.values, name: '\u00A0' } };
  const f = fixture(native);
  expect(f.render().value('name')).toBe('\u00A0');
  f.render().set('category', 'Revised');
  update.mockResolvedValue({
    saved: { ...native, values: { ...native.values, category: 'Revised' } },
  });
  f.render().submit();
  await settle();
  expect(update).toHaveBeenCalledExactlyOnceWith(native, { ...native.values, category: 'Revised' });
  expect(f.render().value('name')).toBe('\u00A0');
  expect(f.render().status).toBe('Community details saved.');
});
