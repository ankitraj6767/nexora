import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import * as receipt from './receipt';
const actor = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000003';
const initial: receipt.Highlight = {
  id,
  owner: actor,
  title: 'Original',
  audience: 'FRIENDS',
  position: 0,
  storyCount: 0,
  coverStoryId: null,
  coverKind: null,
  createdAt: '2027-01-01T00:00:00Z',
  updatedAt: '2027-01-01T00:00:00Z',
};
const create = vi.fn(),
  review = vi.fn();
type Props = {
  children?: ReactNode;
  id?: string;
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
  readFileSync(new URL('./RenameHighlightForm.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'RenameHighlightForm.tsx',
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
    './actions': { renameHighlight: create, readOwnHighlights: review },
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
  const out = {} as typeof import('./RenameHighlightForm');
  const load = compileFunction(source, ['exports', 'require']) as (
    out: typeof import('./RenameHighlightForm'),
    dep: (name: string) => unknown,
  ) => void;
  load(out, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  function render() {
    index = 0;
    const nodes = elements(out.RenameHighlightForm({ initial }));
    return {
      set: (name: string, value: string) =>
        nodes.find((n) => n.props.id === name)?.props.onChange?.({ target: { value } }),
      value: (name: string) => nodes.find((n) => n.props.id === name)?.props.value,
      checked: (name: string) => nodes.find((n) => n.props.id === name)?.props.checked,
      disabled: (name: string) => nodes.find((n) => n.props.id === name)?.props.disabled,
      submit: () =>
        nodes.find((n) => n.type === 'form')?.props.onSubmit?.({ preventDefault: () => {} }),
      click: (label: string) => {
        const n = nodes.find((n) => n.type === 'button' && text(n) === label);
        if (!n || n.props.disabled) throw Error(label);
        n.props.onClick?.();
      },
      contains: (value: string) => nodes.some((n) => text(n).includes(value)),
      hasSubmit: nodes.some((n) => n.type === 'button' && text(n) === 'Save name'),
      status: nodes.find((n) => n.props.role === 'status')?.props.children,
    };
  }
  return { render };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
beforeEach(() => vi.resetAllMocks());

it('actual title-only form no-op and duplicate suppressed, exact confirmed save', async () => {
  const view = fixture();
  view.render().submit();
  await settle();
  expect(create).not.toHaveBeenCalled();
  expect(view.render().value('title')).toBe('Original');
  expect(view.render().value('audience')).toBeUndefined();
  view.render().set('title', 'Revised');
  create.mockResolvedValue({ saved: { ...initial, title: 'Revised' } });
  const form = view.render();
  form.submit();
  form.submit();
  await settle();
  expect(create).toHaveBeenCalledExactlyOnceWith(initial, 'Revised');
  expect(view.render().contains('Highlight name saved and independently confirmed.')).toBe(true);
  expect(view.render().hasSubmit).toBe(false);
});
it('ambiguous save locks draft; current own review never replays or infers original success', async () => {
  const view = fixture();
  view.render().set('title', 'Draft');
  create.mockRejectedValue(Error('unknown'));
  view.render().submit();
  await settle();
  expect(view.render().value('title')).toBe('Draft');
  view.render().submit();
  await settle();
  expect(create).toHaveBeenCalledTimes(1);
  review.mockResolvedValueOnce({ status: 'unavailable' }).mockResolvedValueOnce({
    status: 'ready',
    owner: actor,
    items: [{ ...initial, title: 'Current' }],
  });
  view.render().click('Review current highlight');
  await settle();
  expect(view.render().contains('The draft remains locked.')).toBe(true);
  view.render().click('Review current highlight');
  await settle();
  expect(view.render().contains('Current name: Current')).toBe(true);
  expect(view.render().contains('This read does not confirm the earlier request.')).toBe(true);
  expect(view.render().value('title')).toBe('Draft');
  view.render().submit();
  await settle();
  expect(create).toHaveBeenCalledTimes(1);
  expect(review).toHaveBeenNthCalledWith(1, actor);
  expect(review).toHaveBeenNthCalledWith(2, actor);
});
