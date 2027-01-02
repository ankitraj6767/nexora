import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import * as receipt from '../event-receipt';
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
  readFileSync(new URL('./CreateEventForm.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'CreateEventForm.tsx',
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
    '../event-receipt': receipt,
    './actions': { createPersonalEvent: create, checkEventOwner: review },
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
  const out = {} as typeof import('./CreateEventForm');
  const load = compileFunction(source, ['exports', 'require']) as (
    out: typeof import('./CreateEventForm'),
    dep: (name: string) => unknown,
  ) => void;
  load(out, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  function render() {
    index = 0;
    const nodes = elements(out.CreateEventForm({ owner: actor }));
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
      hasSubmit: nodes.some((n) => n.type === 'button' && text(n) === 'Create event'),
      status: nodes.find((n) => n.props.role === 'status')?.props.children,
    };
  }
  return { render };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
beforeEach(() => vi.resetAllMocks());

function fill(view: ReturnType<typeof fixture>) {
  view.render().set('title', 'Synthetic event');
  view.render().set('startsAt', '2027-01-05T00:30');
  view.render().set('visibility', 'PRIVATE');
}
it('explicit UTC future visibility, one confirmed native create, no duplicate submit', async () => {
  const view = fixture();
  view.render().submit();
  await settle();
  expect(create).not.toHaveBeenCalled();
  fill(view);
  create.mockResolvedValue({
    saved: { id, title: 'Synthetic event', startsAt: '2027-01-05T00:30:00Z', state: 'SCHEDULED' },
  });
  const form = view.render();
  form.submit();
  form.submit();
  await settle();
  expect(create).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledWith(
    actor,
    expect.objectContaining({
      title: 'Synthetic event',
      startsAt: '2027-01-05T00:30',
      visibility: 'PRIVATE',
    }),
  );
  expect(view.render().contains('Event created. Scheduled.')).toBe(true);
  expect(view.render().hasSubmit).toBe(false);
});
it('native completed is not described as scheduled', async () => {
  const view = fixture();
  fill(view);
  create.mockResolvedValue({
    saved: { id, title: 'Synthetic event', startsAt: '2027-01-05T00:30:00Z', state: 'COMPLETED' },
  });
  view.render().submit();
  await settle();
  expect(view.render().contains('Event created. Already completed when confirmed.')).toBe(true);
  expect(view.render().contains('Scheduled.')).toBe(false);
});
it('ambiguous creation locks same draft, current actor review only and no replay', async () => {
  const view = fixture();
  fill(view);
  create.mockRejectedValue(Error('transport'));
  view.render().submit();
  await settle();
  expect(view.render().value('title')).toBe('Synthetic event');
  expect(view.render().hasSubmit).toBe(false);
  view.render().submit();
  await settle();
  expect(create).toHaveBeenCalledTimes(1);
  review.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  view.render().click('Confirm current account for review');
  await settle();
  expect(view.render().contains('Review hosted events')).toBe(false);
  view.render().click('Confirm current account for review');
  await settle();
  expect(view.render().contains('Review hosted events')).toBe(true);
  expect(view.render().contains('The list cannot confirm this original request.')).toBe(true);
  expect(view.render().hasSubmit).toBe(false);
  expect(create).toHaveBeenCalledTimes(1);
});
