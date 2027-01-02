import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import * as receipt from './receipt';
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
  readFileSync(new URL('./CreateTextStoryForm.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'CreateTextStoryForm.tsx',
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
    './receipt': receipt,
    './actions': { publishTextStory: create, checkStoryOwner: review },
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
  const out = {} as typeof import('./CreateTextStoryForm');
  const load = compileFunction(source, ['exports', 'require']) as (
    out: typeof import('./CreateTextStoryForm'),
    dep: (name: string) => unknown,
  ) => void;
  load(out, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  function render() {
    index = 0;
    const nodes = elements(out.CreateTextStoryForm({ owner: actor }));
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
      hasSubmit: nodes.some((n) => n.type === 'button' && text(n) === 'Publish text story'),
      status: nodes.find((n) => n.props.role === 'status')?.props.children,
    };
  }
  return { render };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
beforeEach(() => vi.resetAllMocks());

it('actual form explicit audience, one native publication, no duplicate submission', async () => {
  const view = fixture();
  view.render().submit();
  await settle();
  expect(create).not.toHaveBeenCalled();
  view.render().set('textBody', 'Synthetic story');
  view.render().submit();
  await settle();
  expect(create).not.toHaveBeenCalled();
  view.render().set('audience', 'FRIENDS');
  create.mockResolvedValue({
    saved: { id, createdAt: '2027-01-02T00:30:00Z', expiresAt: '2027-01-03T00:30:00Z' },
  });
  const form = view.render();
  form.submit();
  form.submit();
  await settle();
  expect(create).toHaveBeenCalledExactlyOnceWith(actor, {
    textBody: 'Synthetic story',
    audience: 'FRIENDS',
  });
  expect(view.render().contains('Story published and independently confirmed.')).toBe(true);
  expect(view.render().contains('03 Jan 2027, 00:30 UTC')).toBe(true);
  expect(view.render().hasSubmit).toBe(false);
});
it('ambiguous transport locks original draft, current account review only and never resubmit', async () => {
  const view = fixture();
  view.render().set('textBody', 'Synthetic story');
  view.render().set('audience', 'PRIVATE');
  view.render().submit();
  await settle();
  expect(create).not.toHaveBeenCalled();
  view.render().set('audience', 'CLOSE_FRIENDS');
  create.mockRejectedValue(Error('Unknown'));
  view.render().submit();
  await settle();
  expect(view.render().value('textBody')).toBe('Synthetic story');
  expect(view.render().value('audience')).toBe('CLOSE_FRIENDS');
  view.render().submit();
  await settle();
  expect(create).toHaveBeenCalledTimes(1);
  review.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  view.render().click('Confirm current account for review');
  await settle();
  expect(view.render().contains('Review story history')).toBe(false);
  view.render().click('Confirm current account for review');
  await settle();
  expect(view.render().contains('Review story history')).toBe(true);
  expect(view.render().contains('The history cannot confirm this original request.')).toBe(true);
  view.render().submit();
  await settle();
  expect(create).toHaveBeenCalledTimes(1);
});
