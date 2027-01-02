import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import * as receipt from './receipt';
const actor = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000003';
const initial: receipt.AudiencePost = {
  id,
  owner: actor,
  audience: 'FRIENDS',
  kind: 'TEXT',
  body: 'Own content',
  mediaIds: [],
  createdAt: '2027-01-01T00:00:00Z',
  editedAt: null,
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
  onChange?: (event: { target: { value: string; checked?: boolean } }) => void;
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
  readFileSync(new URL('./ChangeAudienceForm.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'ChangeAudienceForm.tsx',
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
    './actions': { changeAudience: create, readAudiencePost: review },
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
  const out = {} as typeof import('./ChangeAudienceForm');
  const load = compileFunction(source, ['exports', 'require']) as (
    out: typeof import('./ChangeAudienceForm'),
    dep: (name: string) => unknown,
  ) => void;
  load(out, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  function render() {
    index = 0;
    const nodes = elements(out.ChangeAudienceForm({ initial }));
    return {
      set: (name: string, value: string) =>
        nodes.find((n) => n.props.id === name)?.props.onChange?.({ target: { value } }),
      confirm: () =>
        nodes
          .find((n) => n.props.id === 'review')
          ?.props.onChange?.({ target: { value: '', checked: true } }),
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
      hasSubmit: nodes.some((n) => n.type === 'button' && text(n) === 'Confirm audience change'),
      status: nodes.find((n) => n.props.role === 'status')?.props.children,
    };
  }
  return { render };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
beforeEach(() => vi.resetAllMocks());

it('explicit audience review required, changing selected choice resets consent, confirmed exact effective ceiling', async () => {
  const view = fixture();
  view.render().submit();
  await settle();
  expect(create).not.toHaveBeenCalled();
  view.render().set('audience', 'PUBLIC');
  view.render().submit();
  await settle();
  expect(create).not.toHaveBeenCalled();
  view.render().confirm();
  view.render().set('audience', 'FOLLOWERS');
  view.render().submit();
  await settle();
  expect(create).not.toHaveBeenCalled();
  view.render().confirm();
  create.mockResolvedValue({ saved: { ...initial, audience: 'CLOSE_FRIENDS' } });
  const form = view.render();
  form.submit();
  form.submit();
  await settle();
  expect(create).toHaveBeenCalledExactlyOnceWith(initial, 'FOLLOWERS');
  expect(view.render().contains('Effective audience: Close friends')).toBe(true);
  expect(view.render().contains('narrower audience than requested')).toBe(true);
  expect(view.render().hasSubmit).toBe(false);
});
it('unchanged native effective audience truthfully reported and ambiguous review never resubmits', async () => {
  const view = fixture();
  view.render().set('audience', 'PUBLIC');
  view.render().confirm();
  create.mockResolvedValue({ saved: initial });
  view.render().submit();
  await settle();
  expect(view.render().contains('Current audience independently confirmed.')).toBe(true);
  vi.resetAllMocks();
  const second = fixture();
  second.render().set('audience', 'PRIVATE');
  second.render().confirm();
  create.mockRejectedValue(Error('unknown'));
  second.render().submit();
  await settle();
  expect(second.render().value('audience')).toBe('PRIVATE');
  second.render().submit();
  await settle();
  expect(create).toHaveBeenCalledTimes(1);
  review
    .mockResolvedValueOnce({ status: 'unavailable' })
    .mockResolvedValueOnce({ status: 'ready', post: { ...initial, audience: 'CLOSE_FRIENDS' } });
  second.render().click('Review current post');
  await settle();
  expect(second.render().contains('The draft remains locked.')).toBe(true);
  second.render().click('Review current post');
  await settle();
  expect(second.render().contains('Current audience: Close friends')).toBe(true);
  expect(second.render().contains('This read does not confirm the original request.')).toBe(true);
  second.render().submit();
  await settle();
  expect(create).toHaveBeenCalledTimes(1);
  expect(review).toHaveBeenNthCalledWith(2, id, actor);
});
