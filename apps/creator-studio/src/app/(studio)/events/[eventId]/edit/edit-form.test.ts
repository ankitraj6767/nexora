import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import * as receipt from './receipt';
const actor = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000003';
const initial: receipt.EventSnapshot = {
  id,
  owner: actor,
  title: 'Original',
  description: 'Previous',
  visibility: 'PRIVATE',
  startsAt: '2027-01-05T00:30:00.000000000Z',
  endsAt: null,
  timezone: 'UTC',
  locationName: 'Manual place',
  coverMediaId: null,
  createdAt: '2027-01-01T00:00:00.000000000Z',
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
  readFileSync(new URL('./EditEventForm.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'EditEventForm.tsx',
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
    './actions': { updateEventText: create, readEditableEvent: review },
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
  const out = {} as typeof import('./EditEventForm');
  const load = compileFunction(source, ['exports', 'require']) as (
    out: typeof import('./EditEventForm'),
    dep: (name: string) => unknown,
  ) => void;
  load(out, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  function render() {
    index = 0;
    const nodes = elements(out.EditEventForm({ initial }));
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
      hasSubmit: nodes.some((n) => n.type === 'button' && text(n) === 'Save event text'),
      status: nodes.find((n) => n.props.role === 'status')?.props.children,
    };
  }
  return { render };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
beforeEach(() => vi.resetAllMocks());

it('actual form only text fields, no no-op or duplicate submit, confirmed independent success', async () => {
  const view = fixture();
  const first = view.render();
  expect(first.contains('Invitees only')).toBe(true);
  expect(first.contains('Manual place')).toBe(true);
  expect(first.value('title')).toBe('Original');
  expect(first.value('description')).toBe('Previous');
  expect(first.value('visibility')).toBeUndefined();
  first.submit();
  await settle();
  expect(create).not.toHaveBeenCalled();
  view.render().set('title', 'Revised');
  create.mockResolvedValue({ saved: { ...initial, title: 'Revised' } });
  const form = view.render();
  form.submit();
  form.submit();
  await settle();
  expect(create).toHaveBeenCalledExactlyOnceWith(initial, {
    title: 'Revised',
    description: 'Previous',
  });
  expect(view.render().contains('Event text saved and independently confirmed.')).toBe(true);
  expect(view.render().hasSubmit).toBe(false);
});
it('unknown transport locks draft; independent review confirms only current text, never repeats write', async () => {
  const view = fixture();
  view.render().set('description', 'Draft');
  create.mockRejectedValue(Error('unknown'));
  view.render().submit();
  await settle();
  expect(view.render().value('description')).toBe('Draft');
  view.render().submit();
  await settle();
  expect(create).toHaveBeenCalledTimes(1);
  review
    .mockResolvedValueOnce({ status: 'unavailable' })
    .mockResolvedValueOnce({ status: 'ready', event: { ...initial, description: 'Current' } });
  view.render().click('Review current event');
  await settle();
  expect(view.render().contains('The draft remains locked.')).toBe(true);
  view.render().click('Review current event');
  await settle();
  expect(view.render().contains('Current event text (read only)')).toBe(true);
  expect(view.render().contains('Current')).toBe(true);
  expect(view.render().value('description')).toBe('Draft');
  view.render().submit();
  await settle();
  expect(create).toHaveBeenCalledTimes(1);
  expect(review).toHaveBeenNthCalledWith(1, id, actor);
  expect(review).toHaveBeenNthCalledWith(2, id, actor);
});
