import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';

type Props = {
  children?: ReactNode;
  disabled?: boolean;
  href?: string;
  type?: string;
  onClick?: () => void;
  onChange?: (event?: { target: { value: string } }) => void;
};
type Result = {
  ok: boolean;
  code?: string;
  error?: string;
  conversationId?: string;
  omittedMembers?: number;
};
function nodes(node: ReactNode): ReactElement<Props>[] {
  return isValidElement<Props>(node)
    ? [node, ...Children.toArray(node.props.children).flatMap(nodes)]
    : [];
}
const id = '0191bedb-95c0-7000-8000-000000000001';
const viewerId = '0191bedb-95c0-7000-8000-000000000004';
const candidates = [
  { userId: 'first', handle: 'first', verified: false },
  { userId: 'second', handle: 'second', verified: false },
];
const output = ts.transpileModule(
  readFileSync(new URL('./NewConversation.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
function mount() {
  let cursor = 0;
  let visibleCandidates = candidates;
  const state: unknown[] = [];
  let pending: Promise<void> | undefined;
  const createGroup = vi.fn<(title: string, ids: string[], viewerId: string) => Promise<Result>>(
    () => Promise.resolve({ ok: true, conversationId: id, omittedMembers: 1 }),
  );
  const openDirect = vi.fn<() => Promise<Result>>();
  const onScopeChanged = vi.fn();
  const assign = vi.fn(() => {
    throw new Error('navigation refused');
  });
  const exports = {} as typeof import('./NewConversation');
  function AvatarFixture() {
    return null;
  }
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useState(initial: unknown) {
        const i = cursor++;
        if (!(i in state)) state[i] = initial;
        return [
          state[i],
          (next: unknown) => {
            state[i] =
              typeof next === 'function'
                ? (next as (previous: unknown) => unknown)(state[i])
                : next;
          },
        ];
      },
      useRef(initial: unknown) {
        const i = cursor++;
        if (!(i in state)) state[i] = { current: initial };
        return state[i];
      },
      useTransition: () => [
        Boolean(pending),
        (action: () => Promise<void>) => {
          pending = action().finally(() => {
            pending = undefined;
          });
        },
      ],
    },
    '@/i18n/client': { useT: () => (key: string) => key },
    '../messaging-actions': { createGroup, openDirect },
    '../../Avatar': { Avatar: AvatarFixture },
  };
  const load = compileFunction(output, ['exports', 'require', 'window']) as (
    target: typeof exports,
    require: (id: string) => unknown,
    window: { location: { assign: typeof assign } },
  ) => void;
  load(
    exports,
    (module) => {
      if (!(module in deps)) throw new Error('Unexpected dependency ' + module);
      return deps[module];
    },
    { location: { assign } },
  );
  function render() {
    cursor = 0;
    const tree = nodes(
      exports.NewConversation({ candidates: visibleCandidates, viewerId, onScopeChanged }),
    );
    const button = (label: string) =>
      tree.find((n) => n.type === 'button' && n.props.children === label)?.props;
    return {
      button,
      buttons: tree.filter((n) => n.type === 'button'),
      checks: tree.filter((n) => n.type === 'input' && n.props.type === 'checkbox'),
      title: tree.find((n) => n.type === 'input' && n.props.type !== 'checkbox'),
      link: (label: string) =>
        tree.find((n) => n.type === 'a' && n.props.children === label)?.props,
      hasText: (label: string) => tree.some((n) => n.props.children === label),
    };
  }
  function choose() {
    render().checks[0]!.props.onChange!();
    render().checks[1]!.props.onChange!();
    render().title!.props.onChange!({ target: { value: 'Group' } });
    return render().button('messages.createGroup')!.onClick!;
  }
  return {
    render,
    choose,
    createGroup,
    openDirect,
    assign,
    settle: () => pending,
    changeCandidates: (next: typeof candidates) => {
      visibleCandidates = next;
    },
  };
}
it('cannot double-create; confirmed path preserves only the count after interrupted navigation', async () => {
  const f = mount();
  const click = f.choose();
  click();
  click();
  await f.settle();
  click();
  expect(f.createGroup).toHaveBeenCalledExactlyOnceWith('Group', ['first', 'second'], viewerId);
  expect(f.assign).toHaveBeenCalledExactlyOnceWith('/messages/' + id + '?omitted=1');
  expect(f.render().link('common.continue')?.href).toBe('/messages/' + id + '?omitted=1');
  expect(f.render().buttons).toHaveLength(0);
  expect(f.openDirect).not.toHaveBeenCalled();
});
it('ambiguous creation freezes selection and only offers review of the owned inbox', async () => {
  const f = mount();
  f.createGroup.mockResolvedValueOnce({ ok: false, code: 'GROUP_CREATION_UNCONFIRMED' });
  const click = f.choose();
  click();
  await f.settle();
  expect(f.render().hasText('messages.groupCreationUnconfirmed')).toBe(true);
  expect(f.render().link('messages.reviewInbox')?.href).toBe('/messages');
  expect(f.render().button('messages.createGroup')?.disabled).toBe(true);
  expect(f.render().checks.every((n) => n.props.disabled)).toBe(true);
  expect(f.render().title?.props.disabled).toBe(true);
  click();
  expect(f.createGroup).toHaveBeenCalledTimes(1);
  expect(f.assign).not.toHaveBeenCalled();
});

it('selection and title survive independent result-set changes, including an empty search', async () => {
  const f = mount();
  f.changeCandidates([candidates[0]!]);
  f.render().checks[0]!.props.onChange!();
  f.changeCandidates([]);
  expect(f.render().checks).toHaveLength(0);
  f.changeCandidates([candidates[1]!]);
  f.render().checks[0]!.props.onChange!();
  f.render().title!.props.onChange!({ target: { value: 'Retained' } });
  f.changeCandidates([candidates[0]!]);
  f.render().button('messages.createGroup')!.onClick!();
  await f.settle();
  expect(f.createGroup).toHaveBeenCalledExactlyOnceWith('Retained', ['first', 'second'], viewerId);
});
