import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';

type Props = {
  children?: ReactNode;
  disabled?: boolean;
  type?: string;
  href?: string;
  auto?: boolean;
  onClick?: () => void;
  onChange?: (event?: { target: { value: string } }) => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
  'aria-label'?: string;
};
function nodes(node: ReactNode): ReactElement<Props>[] {
  return isValidElement<Props>(node)
    ? [node, ...Children.toArray(node.props.children).flatMap(nodes)]
    : [];
}
type Result = { ok: boolean; code?: string; error?: string; omittedMembers?: number };
const chat = '0191bedb-95c0-7000-8000-000000000001';
const member = '0191bedb-95c0-7000-8000-000000000002';
const other = '0191bedb-95c0-7000-8000-000000000003';
const details = '/messages/' + chat + '/details';
const uncertain = { ok: false, code: 'GROUP_MUTATION_UNCONFIRMED' };
type Component =
  | 'AddMembers'
  | 'GroupRename'
  | 'MemberActions'
  | 'ConversationSettings'
  | 'GroupReceiptLink';
function mount(component: Component, props: Record<string, unknown>) {
  let cursor = 0;
  let pending: Promise<void> | undefined;
  const state: unknown[] = [];
  const addMembers = vi.fn<() => Promise<Result>>(() =>
    Promise.resolve({ ok: true, omittedMembers: 1 }),
  );
  const renameConversation = vi.fn<() => Promise<Result>>(() => Promise.resolve({ ok: true }));
  const promoteMember = vi.fn<() => Promise<Result>>(() => Promise.resolve(uncertain));
  const removeMember = vi.fn<() => Promise<Result>>(() => Promise.resolve({ ok: true }));
  const leaveConversation = vi.fn<() => Promise<Result>>(() => Promise.resolve(uncertain));
  const assign = vi.fn(() => {
    throw new Error('navigation interrupted');
  });
  const refresh = vi.fn();
  function GroupReceiptFixture() {
    return null;
  }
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
      useEffect: (effect: () => void) => effect(),
    },
    'next/navigation': { useRouter: () => ({ refresh }) },
    '@/i18n/client': {
      useT: () => (key: string, vars?: { count?: number }) =>
        key + (vars?.count !== undefined ? ':' + vars.count : ''),
    },
    '@/lib/format': { absoluteTime: (x: string) => x },
    '../../messaging-actions': {
      addMembers,
      renameConversation,
      promoteMember,
      removeMember,
      leaveConversation,
      setMuted: vi.fn(),
      setNotificationLevel: vi.fn(),
      readConversationSettings: vi.fn(),
    },
    './GroupReceiptLink': { GroupReceiptLink: GroupReceiptFixture },
    '../../../Avatar': { Avatar: AvatarFixture },
  };
  const exports: Record<string, (props: Record<string, unknown>) => ReactNode> = {};
  const output = ts.transpileModule(
    readFileSync(new URL('./' + component + '.tsx', import.meta.url), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  const load = compileFunction(output, ['exports', 'require', 'window']) as (
    target: typeof exports,
    require: (name: string) => unknown,
    window: { location: { assign: typeof assign } },
  ) => void;
  load(
    exports,
    (name) => {
      if (!(name in deps)) throw Error('Unexpected detail fixture dependency ' + name);
      return deps[name];
    },
    { location: { assign } },
  );
  function render() {
    cursor = 0;
    const tree = nodes(exports[component]!(props));
    const button = (label: string) =>
      tree.find(
        (n) =>
          n.type === 'button' && (n.props.children === label || n.props['aria-label'] === label),
      )?.props;
    return {
      button,
      buttons: tree.filter((n) => n.type === 'button'),
      checks: tree.filter((n) => n.type === 'input' && n.props.type === 'checkbox'),
      input: tree.find((n) => n.type === 'input' && n.props.type !== 'checkbox'),
      form: tree.find((n) => n.type === 'form'),
      receipt: tree.find((n) => n.type === GroupReceiptFixture)?.props,
      link: tree.find((n) => n.type === 'a')?.props,
      hasText: (label: string) =>
        tree.some(
          (n) => n.props.children === label || Children.toArray(n.props.children).includes(label),
        ),
    };
  }
  return {
    render,
    addMembers,
    renameConversation,
    promoteMember,
    removeMember,
    leaveConversation,
    assign,
    refresh,
    settle: () => pending,
  };
}

it('partial add reports the exact count and leaves only a deliberate fresh details link, never repeating the write', async () => {
  const f = mount('AddMembers', {
    conversationId: chat,
    candidates: [
      { userId: member, handle: 'one' },
      { userId: other, handle: 'two' },
    ],
  });
  f.render().checks[0]!.props.onChange!();
  f.render().checks[1]!.props.onChange!();
  const submit = f.render().button('messages.addCount:2')!.onClick!;
  submit();
  submit();
  await f.settle();
  submit();
  expect(f.addMembers).toHaveBeenCalledExactlyOnceWith(chat, [member, other]);
  expect(f.render().hasText('messages.groupAddConfirmed')).toBe(true);
  expect(f.render().hasText('messages.addedCount:1')).toBe(false);
  expect(f.render().hasText('messages.addOmitted:1')).toBe(true);
  expect(f.render().receipt).toMatchObject({ href: details, auto: false });
  expect(f.render().buttons).toHaveLength(0);
  expect(f.refresh).not.toHaveBeenCalled();
});
it('rename saves once, then offers the confirmed details navigation instead of repeating submission', async () => {
  const f = mount('GroupRename', { conversationId: chat, currentTitle: 'Old' });
  f.render().input!.props.onChange!({ target: { value: 'New' } });
  const submit = f.render().form!.props.onSubmit!;
  submit({ preventDefault: vi.fn() });
  submit({ preventDefault: vi.fn() });
  await f.settle();
  expect(f.renameConversation).toHaveBeenCalledExactlyOnceWith(chat, 'New');
  expect(f.render().receipt).toMatchObject({ href: details, auto: true });
  expect(f.render().form).toBeUndefined();
  expect(f.refresh).not.toHaveBeenCalled();
});
it('ambiguous promotion cannot replay or remove the same member; only explicit details reconciliation remains', async () => {
  const f = mount('MemberActions', { conversationId: chat, memberId: member, memberName: 'One' });
  const promote = f.render().button('messages.makeAdmin')!.onClick!;
  promote();
  await f.settle();
  promote();
  expect(f.promoteMember).toHaveBeenCalledExactlyOnceWith(chat, member);
  expect(f.removeMember).not.toHaveBeenCalled();
  expect(f.render().receipt).toMatchObject({ href: details, auto: false });
  expect(f.render().hasText('messages.groupMutationUnconfirmed')).toBe(true);
  expect(f.render().buttons).toHaveLength(0);
});
it('member removal confirmation cancel issues no write, and the confirmed removal reads fresh details', async () => {
  const f = mount('MemberActions', { conversationId: chat, memberId: member, memberName: 'One' });
  f.render().button('messages.removeMemberLabel')!.onClick!();
  f.render().button('common.cancel')!.onClick!();
  expect(f.removeMember).not.toHaveBeenCalled();
  f.render().button('messages.removeMemberLabel')!.onClick!();
  const remove = f.render().button('common.remove')!.onClick!;
  remove();
  remove();
  await f.settle();
  expect(f.removeMember).toHaveBeenCalledExactlyOnceWith(chat, member);
  expect(f.render().receipt).toMatchObject({ href: details, auto: true });
});
for (const ok of [true, false]) {
  it(
    'leave ' +
      (ok ? 'confirmed' : 'uncertain') +
      ' never replays and returns or reconciles through owned inbox',
    async () => {
      const f = mount('ConversationSettings', {
        conversationId: chat,
        muted: false,
        notificationLevel: 'ALL',
        isGroup: true,
        isAdmin: true,
        otherCount: 2,
      });
      f.leaveConversation.mockResolvedValueOnce(ok ? { ok: true } : uncertain);
      f.render().button('messages.leaveGroup')!.onClick!();
      const leave = f.render().button('messages.leaveGroup')!.onClick!;
      leave();
      await f.settle();
      leave();
      expect(f.leaveConversation).toHaveBeenCalledExactlyOnceWith(chat);
      expect(f.render().receipt).toMatchObject({ href: '/messages', auto: ok });
      expect(f.render().buttons).toHaveLength(0);
      expect(f.refresh).not.toHaveBeenCalled();
    },
  );
}
it('confirmed document navigation is attempted once and leaves a real href if interrupted', () => {
  const f = mount('GroupReceiptLink', { href: details, label: 'Continue', auto: true });
  expect(f.render().link?.href).toBe(details);
  expect(f.render().link?.href).toBe(details);
  expect(f.assign).toHaveBeenCalledExactlyOnceWith(details);
  const manual = mount('GroupReceiptLink', { href: details, label: 'Continue', auto: false });
  expect(manual.render().link?.href).toBe(details);
  expect(manual.assign).not.toHaveBeenCalled();
});
