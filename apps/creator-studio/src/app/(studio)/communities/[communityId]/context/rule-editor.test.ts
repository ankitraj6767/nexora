import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import * as receipt from './rule-receipt';
const actor = '00000000-0000-4000-8000-000000000001',
  communityId = '00000000-0000-4000-8000-000000000002',
  a = '00000000-0000-4000-8000-000000000003',
  b = '00000000-0000-4000-8000-000000000004';
const scope: receipt.RuleScope = { actor, communityId, role: 'OWNER', slug: 'fixture' };
const initial: receipt.RuleRow[] = [
  { id: a, number: 2, title: 'First', description: 'Old detail' },
];
const add = vi.fn(),
  edit = vi.fn(),
  review = vi.fn();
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
function text(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (isValidElement<Props>(node)) return Children.toArray(node.props.children).map(text).join('');
  return '';
}
const source = ts.transpileModule(
  readFileSync(new URL('./RuleEditor.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'RuleEditor.tsx',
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
    './rule-receipt': receipt,
    './rule-actions': { addRule: add, editRule: edit, reviewRules: review },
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
  const exports = {} as typeof import('./RuleEditor');
  const run = compileFunction(source, ['exports', 'require']) as (
    out: typeof exports,
    dep: (name: string) => unknown,
  ) => void;
  run(exports, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  function render() {
    index = 0;
    const root = exports.RuleEditor({ scope, initialRules: initial }),
      nodes = elements(root);
    return {
      value: (name: string) => nodes.find((n) => n.props.name === name)?.props.value,
      disabled: (name: string) => nodes.find((n) => n.props.name === name)?.props.disabled,
      set: (name: string, value: string) =>
        nodes.find((n) => n.props.name === name)?.props.onChange?.({ target: { value } }),
      submit: () =>
        nodes.find((n) => n.type === 'form')?.props.onSubmit?.({ preventDefault: () => {} }),
      click: (label: string) => {
        const button = nodes.find((n) => n.type === 'button' && text(n) === label);
        if (!button || button.props.disabled) throw Error(label);
        button.props.onClick?.();
      },
      has: (label: string) => nodes.some((n) => n.type === 'button' && text(n) === label),
      status: nodes.find((n) => n.props.role === 'status')?.props.children,
      error: nodes.find((n) => n.props.role === 'alert')?.props.children,
    };
  }
  return { render };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
beforeEach(() => vi.resetAllMocks());
it('ordinary create exact receipt adds a stable rule without renumbering or repeated submission', async () => {
  const f = fixture();
  f.render().set('title', 'New rule');
  f.render().set('description', 'Notice');
  const created = { id: b, number: 9, title: 'New rule', description: 'Notice' };
  add.mockResolvedValue({ status: 'saved', rule: created, rules: [...initial, created] });
  const form = f.render();
  form.submit();
  form.submit();
  await settle();
  expect(add).toHaveBeenCalledExactlyOnceWith(scope, initial, {
    title: 'New rule',
    description: 'Notice',
  });
  expect(f.render().has('Edit rule 2')).toBe(true);
  expect(f.render().has('Edit rule 9')).toBe(true);
  expect(f.render().status).toBe('Rule details confirmed.');
});
it('ambiguous addition retains exact draft; matching text in explicit current read never confirms/replays', async () => {
  const f = fixture();
  f.render().set('title', 'New rule');
  add.mockRejectedValue(Error('lost'));
  f.render().submit();
  await settle();
  expect(f.render().disabled('title')).toBe(true);
  expect(f.render().has('Add rule')).toBe(false);
  const duplicate = { id: b, number: 9, title: 'New rule', description: '' };
  review.mockResolvedValue({ status: 'ready', value: [...initial, duplicate] });
  f.render().click('Review current rules');
  await settle();
  expect(review).toHaveBeenCalledExactlyOnceWith(scope);
  expect(add).toHaveBeenCalledTimes(1);
  expect(f.render().value('title')).toBe('New rule');
  expect(f.render().status).toBeUndefined();
  expect(f.render().error).toContain('addition is still unconfirmed');
  expect(f.render().has('Add rule')).toBe(false);
  review.mockResolvedValueOnce({ status: 'denied' });
  f.render().click('Review current rules');
  await settle();
  expect(f.render().has('Discard draft and start a new rule')).toBe(false);
  expect(f.render().value('title')).toBe('New rule');
  f.render().click('Review current rules');
  await settle();
  f.render().click('Discard draft and start a new rule');
  expect(f.render().value('title')).toBe('');
  expect(f.render().has('Add rule')).toBe(true);
  expect(add).toHaveBeenCalledTimes(1);
});
it('stale edit reviews current list, retains only changed fields and never silently writes', async () => {
  const f = fixture();
  f.render().click('Edit rule 2');
  f.render().set('description', 'Edited');
  edit.mockResolvedValue({ status: 'review', outcome: 'not-sent', message: 'Stale' });
  f.render().submit();
  await settle();
  expect(edit).toHaveBeenCalledExactlyOnceWith(scope, initial, a, {
    title: 'First',
    description: 'Edited',
  });
  const revised = { ...initial[0]!, title: 'Concurrent title' };
  review.mockResolvedValue({ status: 'ready', value: [revised] });
  f.render().click('Review current rules');
  await settle();
  expect(f.render().value('title')).toBe('Concurrent title');
  expect(f.render().value('description')).toBe('Edited');
  expect(edit).toHaveBeenCalledTimes(1);
  expect(f.render().error).toContain('retained');
  edit.mockResolvedValue({
    status: 'saved',
    rule: { ...revised, description: 'Edited' },
    rules: [{ ...revised, description: 'Edited' }],
  });
  f.render().submit();
  await settle();
  expect(edit).toHaveBeenLastCalledWith(scope, [revised], a, {
    title: 'Concurrent title',
    description: 'Edited',
  });
});
it('exact existing rule readback can match draft but does not replay; unavailable role stays blocked', async () => {
  const f = fixture();
  f.render().click('Edit rule 2');
  f.render().set('title', 'Edited');
  edit.mockResolvedValue({ status: 'review', outcome: 'unknown', message: 'Unknown' });
  f.render().submit();
  await settle();
  review.mockResolvedValueOnce({ status: 'unavailable' });
  f.render().click('Review current rules');
  await settle();
  expect(f.render().disabled('title')).toBe(true);
  expect(f.render().has('Save rule')).toBe(false);
  review.mockResolvedValueOnce({ status: 'ready', value: [{ ...initial[0]!, title: 'Edited' }] });
  f.render().click('Review current rules');
  await settle();
  expect(f.render().status).toBe('The current rule matches your draft.');
  expect(edit).toHaveBeenCalledTimes(1);
});
