import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';

type Component = typeof import('./MediaItemControls').MediaItemControls;
type Props = {
  children?: ReactNode;
  type?: string;
  role?: string;
  value?: string;
  onClick?: () => unknown;
  onSubmit?: (event: { preventDefault: () => void }) => void;
  onChange?: (event: { target: { value: string } }) => void;
};
const ownerId = '00000000-0000-4000-8000-000000000009';
const asset = '00000000-0000-4000-8000-000000000001';
const save = vi.fn();
const remove = vi.fn();
const read = vi.fn();
const output = ts.transpileModule(
  readFileSync(new URL('./MediaItemControls.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'MediaItemControls.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(output, ['exports', 'require']) as (
  exports: { MediaItemControls: Component },
  dependency: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
function fixture() {
  const hooks: unknown[] = [];
  let at = 0;
  const onAltText = vi.fn();
  const onDeleted = vi.fn();
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    './actions': { saveAltText: save, deleteMedia: remove, readMediaMutation: read },
    react: {
      useId: () => 'fixture',
      useState: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = initial;
        return [
          hooks[slot],
          (v: unknown) => {
            hooks[slot] = v;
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
  const compiled = {} as { MediaItemControls: Component };
  load(compiled, (name) => {
    if (!(name in deps)) throw new Error(name);
    return deps[name];
  });
  function render() {
    at = 0;
    const nodes = elements(
      compiled.MediaItemControls({
        ownerId,
        assetId: asset,
        altText: 'Before',
        canDescribe: true,
        inUse: false,
        onAltText,
        onDeleted,
      }),
    );
    return {
      click: (label: string) => {
        const action = nodes.find((n) => n.type === 'button' && n.props.children === label)?.props
          .onClick;
        if (!action) throw new Error(label);
        action();
      },
      hasButton: (label: string) =>
        nodes.some((n) => n.type === 'button' && n.props.children === label),
      submit: () => {
        const fn = nodes.find((n) => n.type === 'form')?.props.onSubmit;
        if (!fn) throw new Error('form');
        fn({ preventDefault: () => {} });
      },
      type: (value: string) =>
        nodes.find((n) => n.type === 'textarea')?.props.onChange?.({ target: { value } }),
      draft: nodes.find((n) => n.type === 'textarea')?.props.value,
      status: nodes.find((n) => n.props.role === 'status')?.props.children,
      error: nodes.find((n) => n.props.role === 'alert')?.props.children,
    };
  }
  return { render, onAltText, onDeleted };
}
beforeEach(() => vi.resetAllMocks());
it('preserves typed draft after ambiguous save, blocks repeat write and resolves only exact readback', async () => {
  const view = fixture();
  view.render().click('Edit description');
  view.render().type('After');
  save.mockResolvedValue({ check: true, error: 'Unknown' });
  const same = view.render();
  same.submit();
  same.submit();
  await settle();
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0]?.[0]).toBe(ownerId);
  expect(view.render().draft).toBe('After');
  expect(view.render().hasButton('Save')).toBe(false);
  expect(view.onAltText).not.toHaveBeenCalled();
  read.mockResolvedValue({ current: 'After' });
  view.render().click('Check current description');
  await settle();
  expect(view.render().status).toBe('Description saved.');
  expect(read).toHaveBeenCalledExactlyOnceWith(ownerId, asset);
  expect(view.onAltText).toHaveBeenCalledExactlyOnceWith('After');
  expect(save).toHaveBeenCalledTimes(1);
});
it('does not confirm deletion from ambiguous result or unavailable readback', async () => {
  const view = fixture();
  view.render().click('Delete');
  remove.mockResolvedValue({ check: true, error: 'Unknown' });
  const same = view.render();
  same.submit();
  same.submit();
  await settle();
  expect(remove).toHaveBeenCalledTimes(1);
  expect(remove.mock.calls[0]?.[0]).toBe(ownerId);
  expect(view.onDeleted).not.toHaveBeenCalled();
  read.mockResolvedValue({ unavailable: true });
  view.render().click('Check file status');
  await settle();
  expect(view.onDeleted).not.toHaveBeenCalled();
  expect(view.render().hasButton('Refresh library')).toBe(true);
  expect(view.render().hasButton('Confirm')).toBe(false);
});
it('clears the card only after explicit confirmed 204 receipt', async () => {
  const view = fixture();
  view.render().click('Delete');
  expect(remove).not.toHaveBeenCalled();
  remove.mockResolvedValue({ done: 'Deleted' });
  view.render().submit();
  await settle();
  expect(view.onDeleted).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledTimes(1);
});
