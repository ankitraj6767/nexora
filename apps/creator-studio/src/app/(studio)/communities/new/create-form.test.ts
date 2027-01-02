import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import * as receipt from './create-receipt';
const actor = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000003';
const create = vi.fn(),
  review = vi.fn();
type Props = {
  children?: ReactNode;
  name?: string;
  value?: string;
  checked?: boolean;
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
function text(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (isValidElement<Props>(node)) return Children.toArray(node.props.children).map(text).join('');
  return '';
}
const source = ts.transpileModule(
  readFileSync(new URL('./CreateCommunityForm.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'CreateCommunityForm.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;

function fixture() {
  const hooks: unknown[] = [];
  let index = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': { default: 'a' },
    './create-receipt': receipt,
    './actions': { createCommunity: create, checkCreationOwner: review },
    react: {
      useState: (initial: unknown) => {
        const i = index++;
        if (!(i in hooks)) hooks[i] = initial;
        return [
          hooks[i],
          (value: unknown) => {
            hooks[i] = value;
          },
        ];
      },
      useRef: (initial: unknown) => {
        const i = index++;
        if (!(i in hooks)) hooks[i] = { current: initial };
        return hooks[i];
      },
    },
  };
  const out = {} as typeof import('./CreateCommunityForm');
  const load = compileFunction(source, ['exports', 'require']) as (
    out: typeof import('./CreateCommunityForm'),
    dep: (name: string) => unknown,
  ) => void;
  load(out, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  function render() {
    index = 0;
    const nodes = elements(out.CreateCommunityForm({ owner: actor }));
    return {
      set: (name: string, value: string) =>
        nodes.find((n) => n.props.name === name)?.props.onChange?.({ target: { value } }),
      value: (name: string) => nodes.find((n) => n.props.name === name)?.props.value,
      checked: (name: string) => nodes.find((n) => n.props.name === name)?.props.checked,
      disabled: (name: string) => nodes.find((n) => n.props.name === name)?.props.disabled,
      submit: () =>
        nodes.find((n) => n.type === 'form')?.props.onSubmit?.({ preventDefault: () => {} }),
      click: (label: string) => {
        const n = nodes.find((n) => n.type === 'button' && text(n) === label);
        if (!n || n.props.disabled) throw Error(label);
        n.props.onClick?.();
      },
      contains: (value: string) => nodes.some((n) => text(n).includes(value)),
      hasSubmit: nodes.some((n) => n.type === 'button' && text(n) === 'Create community'),
      status: nodes.find((n) => n.props.role === 'status')?.props.children,
    };
  }
  return { render };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
beforeEach(() => vi.resetAllMocks());
function fill(view: ReturnType<typeof fixture>) {
  view.render().set('name', 'Synthetic community');
  view.render().set('slug', 'synthetic-community');
  view.render().set('visibility', 'PRIVATE');
}
it('chooses explicit visibility and forces private approval before exact single submit', async () => {
  const view = fixture();
  view.render().submit();
  await settle();
  expect(create).not.toHaveBeenCalled();
  fill(view);
  expect(view.render().checked('approvalRequired')).toBe(true);
  expect(view.render().disabled('approvalRequired')).toBe(true);
  create.mockResolvedValue({ saved: { id, slug: 'synthetic-community' } });
  const form = view.render();
  form.submit();
  form.submit();
  await settle();
  expect(create).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledWith(
    actor,
    expect.objectContaining({ slug: 'synthetic-community', visibility: 'PRIVATE' }),
  );
  expect(view.render().contains('Community created: c/synthetic-community')).toBe(true);
  expect(view.render().hasSubmit).toBe(false);
});
it('uncertain creation retains immutable draft and only enables read-only listing review for exact owner', async () => {
  const view = fixture();
  fill(view);
  create.mockRejectedValue(Error('transport'));
  view.render().submit();
  await settle();
  expect(view.render().value('slug')).toBe('synthetic-community');
  expect(view.render().hasSubmit).toBe(false);
  view.render().submit();
  await settle();
  expect(create).toHaveBeenCalledTimes(1);
  review.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  view.render().click('Confirm current account for review');
  await settle();
  expect(view.render().contains('Review my communities')).toBe(false);
  view.render().click('Confirm current account for review');
  await settle();
  expect(view.render().contains('Review my communities')).toBe(true);
  expect(view.render().contains('A listing cannot confirm the original creation request.')).toBe(
    true,
  );
  expect(view.render().hasSubmit).toBe(false);
  expect(create).toHaveBeenCalledTimes(1);
});
