import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { createTranslator } from '@/i18n/translate';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import type { ActionResult } from '../../actions';

type Tray = typeof import('./RequestBulkTray').RequestBulkTray;
type Row = Parameters<Tray>[0]['rows'][number];
const owner = '11111111-1111-4111-8111-111111111111';
const other = '99999999-9999-4999-8999-999999999999';
const rows: Row[] = [0, 1, 2, 3].map((i) => ({
  conversationId: `conversation-${i}`,
  requestId: `request-${i}`,
  selectable: i < 3,
  label: `Visible sender ${i}`,
  content: jsx('p', { children: `Current request ${i}` }),
  open: jsx('a', { href: `/messages/conversation-${i}`, children: 'Open current request' }),
}));
const source = ts.transpileModule(
  readFileSync(new URL('./RequestBulkTray.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
    },
  },
).outputText;
function nodes(value: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (!isValidElement<Record<string, unknown>>(value)) return [];
  return [value, ...Children.toArray(value.props.children as ReactNode).flatMap(nodes)];
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}
function mount(locale: 'en' | 'hi' = 'en') {
  let actor: string | undefined = owner;
  let currentRows = rows;
  let currentOwner = owner;
  let cursor = 0;
  const slots: unknown[] = [];
  const cleanup: (() => void)[] = [];
  const effects: (() => void)[] = [];
  const decline = vi.fn<(id: string, owner: string) => Promise<ActionResult>>(() =>
    Promise.resolve({ ok: true }),
  );
  const t = createTranslator(locale, locale === 'en' ? en : hi, en);
  const RowActions = () => null;
  const dep: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useState(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (next: unknown) => {
            slots[i] = next;
          },
        ];
      },
      useRef(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i];
      },
      useLayoutEffect(effect: () => void | (() => void)) {
        const i = cursor++;
        if (!(i in slots)) {
          slots[i] = true;
          effects.push(() => {
            const close = effect();
            if (close) cleanup.push(close);
          });
        }
      },
    },
    '@/i18n/client': { useT: () => t },
    '@/app/_post/reactions': { useReactionViewer: () => actor },
    '../messaging-actions': { declineSelectedMessageRequest: decline },
    './RequestRowActions': { RequestRowActions: RowActions },
  };
  const compiled = {} as { RequestBulkTray: Tray };
  const load = compileFunction(source, ['exports', 'require']) as (
    target: typeof compiled,
    require: (name: string) => unknown,
  ) => void;
  load(compiled, (name: string) => {
    if (!(name in dep)) throw Error('Unexpected fixture import ' + name);
    return dep[name];
  });
  function render() {
    cursor = 0;
    const tree = nodes(compiled.RequestBulkTray({ owner: currentOwner, rows: currentRows }));
    for (const effect of effects.splice(0)) effect();
    const button = (text: string) =>
      tree.find((n) => n.type === 'button' && n.props.children === text)?.props;
    const checkboxes = tree.filter((n) => n.type === 'input' && n.props.type === 'checkbox');
    const choose = (i: number, checked = true) => {
      const props = checkboxes[i]?.props;
      expect(props).toBeDefined();
      expect(props?.disabled).toBe(false);
      (props?.onChange as (ev: unknown) => void)({ currentTarget: { checked } });
    };
    const click = (text: string) => {
      const props = button(text);
      expect(props).toBeDefined();
      expect(props?.disabled).not.toBe(true);
      (props?.onClick as () => void)();
    };
    return {
      tree,
      button,
      checkboxes,
      choose,
      click,
      hasText: (text: string) => tree.some((n) => n.props.children === text),
      rowActions: tree.filter((n) => n.type === RowActions),
      links: tree.filter((n) => n.type === 'a'),
    };
  }
  render(); // mount effect sets ordinary hydration readiness
  return {
    render,
    decline,
    t,
    setActor: (next: string | undefined) => {
      actor = next;
    },
    replaceRows: () => {
      currentRows = [...rows];
    },
    setOwner: (next: string) => {
      currentOwner = next;
    },
    unmount: () => {
      for (const close of cleanup) close();
    },
  };
}
function selectAll(f: ReturnType<typeof mount>) {
  f.render().click(f.t('messages.bulkSelect'));
  expect(f.render().checkboxes).toHaveLength(3);
  expect(f.render().rowActions).toHaveLength(0);
  const state = f.render();
  state.choose(2);
  state.choose(0);
  state.choose(1);
  f.render().click(f.t('messages.bulkDecline'));
  expect(f.render().hasText(f.t('messages.bulkConfirmBody', { count: 3 }))).toBe(true);
  return f.render().button(f.t('messages.bulkConfirmAction'))?.onClick as () => void;
}

it('requires explicit selection and separate destructive confirmation, dispatching exact selected visible rows in tray order one at a time', async () => {
  const f = mount();
  const first = deferred<ActionResult>(),
    second = deferred<ActionResult>();
  f.decline.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  expect(f.render().rowActions).toHaveLength(4);
  f.render().click(f.t('messages.bulkSelect'));
  expect(f.render().checkboxes).toHaveLength(3);
  expect(f.render().button(f.t('messages.bulkDecline'))?.disabled).toBe(true);
  f.render().choose(2);
  f.render().choose(0);
  expect(f.render().hasText(f.t('messages.bulkSelected', { count: 2 }))).toBe(true);
  expect(f.decline).not.toHaveBeenCalled();
  f.render().click(f.t('messages.bulkDecline'));
  const confirm = f.render();
  expect(confirm.hasText(f.t('messages.bulkConfirmBody', { count: 2 }))).toBe(true);
  expect(confirm.checkboxes.every((box) => box.props.disabled === true)).toBe(true);
  const old = confirm.button(f.t('messages.bulkConfirmAction'))?.onClick as () => void;
  old();
  old();
  expect(f.decline.mock.calls).toEqual([['request-0', owner]]);
  await flush();
  expect(f.decline).toHaveBeenCalledTimes(1);
  first.resolve({ ok: true });
  await flush();
  expect(f.decline.mock.calls).toEqual([
    ['request-0', owner],
    ['request-2', owner],
  ]);
  second.resolve({ ok: true });
  await flush();
  const review = f.render();
  expect(review.hasText(f.t('messages.bulkResult', { confirmed: 2, unknown: 0, unsent: 0 }))).toBe(
    true,
  );
  expect(review.links.some((link) => link.props.href === '/messages/requests')).toBe(true);
  expect(review.tree.filter((n) => n.type === 'button')).toHaveLength(0);
  expect(review.hasText('Current request 0')).toBe(false);
  old();
  await flush();
  expect(f.decline).toHaveBeenCalledTimes(2);
});

it.each(['unconfirmed', 'throw', 'definite-refusal'])(
  'stops on the first %s receipt with exact confirmed/unknown/unattempted counts and retires all old actions',
  async (kind) => {
    const f = mount();
    f.decline.mockResolvedValueOnce({ ok: true });
    if (kind === 'throw') f.decline.mockRejectedValueOnce(new Error('Synthetic lost receipt'));
    else
      f.decline.mockResolvedValueOnce({
        ok: false,
        code: kind === 'definite-refusal' ? 'NOT_FOUND' : 'DECLINE_UNCONFIRMED',
      });
    const confirm = selectAll(f);
    confirm();
    await flush();
    expect(f.decline.mock.calls).toEqual([
      ['request-0', owner],
      ['request-1', owner],
    ]);
    const review = f.render();
    expect(
      review.hasText(f.t('messages.bulkResult', { confirmed: 1, unknown: 1, unsent: 1 })),
    ).toBe(true);
    expect(review.rowActions).toHaveLength(0);
    expect(review.checkboxes).toHaveLength(0);
    confirm();
    await flush();
    expect(f.decline).toHaveBeenCalledTimes(2);
  },
);

it('owner changes during an in-flight receipt stop all later dispatch and never paint old rows or result on successor', async () => {
  const f = mount();
  const first = deferred<ActionResult>();
  f.decline.mockReturnValueOnce(first.promise);
  selectAll(f)();
  f.setActor(other);
  const retired = f.render();
  expect(retired.hasText('Current request 0')).toBe(false);
  first.resolve({ ok: true });
  await flush();
  expect(f.decline).toHaveBeenCalledTimes(1);
  expect(
    f.render().hasText(f.t('messages.bulkResult', { confirmed: 1, unknown: 0, unsent: 2 })),
  ).toBe(false);
  f.setActor(owner);
  expect(f.render().rowActions).toHaveLength(0);
});

it('unmount stops dispatch before the next selected row even when first receipt later succeeds', async () => {
  const f = mount();
  const first = deferred<ActionResult>();
  f.decline.mockReturnValueOnce(first.promise);
  selectAll(f)();
  f.unmount();
  first.resolve({ ok: true });
  await flush();
  expect(f.decline).toHaveBeenCalledTimes(1);
});

it('a replaced current tray invalidates captured confirmation even with same owner and IDs', async () => {
  const f = mount();
  const confirm = selectAll(f);
  f.replaceRows();
  expect(f.render().rowActions).toHaveLength(0);
  confirm();
  await flush();
  expect(f.decline).not.toHaveBeenCalled();
});

it('a single dispatch synchronously interlocks bulk before React commits, and bulk selection interlocks stale single click', () => {
  const f = mount();
  const state = f.render();
  const enter = state.button(f.t('messages.bulkSelect'))?.onClick as () => void;
  const claim = state.rowActions[0]?.props.claimDecision as () => boolean;
  expect(claim()).toBe(true);
  enter();
  expect(f.render().button(f.t('messages.bulkSelect'))?.disabled).toBe(true);
  expect(f.render().checkboxes).toHaveLength(0);
  expect(f.decline).not.toHaveBeenCalled();
  const g = mount();
  const staleClaim = g.render().rowActions[0]?.props.claimDecision as () => boolean;
  g.render().click(g.t('messages.bulkSelect'));
  expect(staleClaim()).toBe(false);
  expect(g.render().checkboxes).toHaveLength(3);
});

it('cancel confirmation and selection never sends; existing individual controls return with same visible rows', () => {
  const f = mount('hi');
  selectAll(f);
  f.render().click(f.t('common.cancel'));
  expect(f.render().hasText(f.t('messages.bulkSelected', { count: 3 }))).toBe(true);
  f.render().click(f.t('common.cancel'));
  expect(f.render().rowActions).toHaveLength(4);
  expect(f.decline).not.toHaveBeenCalled();
});

it('exact native current-owner mismatch retires old tray without displaying prior counts or sending later requests', async () => {
  const f = mount();
  f.decline.mockResolvedValueOnce({ ok: false, code: 'DRAFT_SCOPE_CHANGED' });
  selectAll(f)();
  await flush();
  expect(f.decline).toHaveBeenCalledTimes(1);
  expect(f.render().rowActions).toHaveLength(0);
  expect(
    f.render().hasText(f.t('messages.bulkResult', { confirmed: 0, unknown: 1, unsent: 2 })),
  ).toBe(false);
});

it('an inconsistent action result with ok plus failure code is not a confirmed decline and stops selection', async () => {
  const f = mount();
  f.decline.mockResolvedValueOnce({ ok: true, code: 'DECLINE_UNCONFIRMED' });
  selectAll(f)();
  await flush();
  expect(f.decline).toHaveBeenCalledTimes(1);
  expect(
    f.render().hasText(f.t('messages.bulkResult', { confirmed: 0, unknown: 1, unsent: 2 })),
  ).toBe(true);
});
