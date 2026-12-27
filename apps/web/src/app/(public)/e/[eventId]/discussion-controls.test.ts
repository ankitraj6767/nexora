import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import {
  exactDiscussionPage,
  confirmedDiscussionPost,
  discussionText,
} from '@/lib/event-discussion-receipt';
import type { Page, PostView } from '@/lib/types';
type Component = typeof import('./EventDiscussion');
type Props = Parameters<Component['EventDiscussion']>[0];
type Node = { type: unknown; props: Record<string, unknown> };
const eventId = '11111111-1111-4111-8111-111111111111',
  viewer = '22222222-2222-4222-8222-222222222222',
  firstId = '33333333-3333-4333-8333-333333333333',
  olderId = '44444444-4444-4444-8444-444444444444',
  other = '55555555-5555-4555-8555-555555555555',
  cursor = 'signed_exact_origin';
const first: PostView = {
  id: firstId,
  authorId: viewer,
  authorHandle: 'fixture',
  authorDisplayName: 'Fixture',
  kind: 'TEXT',
  body: 'first',
  audience: 'PUBLIC',
  replySettings: 'EVERYONE',
  allowReshare: false,
  entities: [],
  reactionCount: 0,
  commentCount: 0,
  shareCount: 0,
  canReply: true,
  isOwn: true,
  createdAt: '2026-12-25T12:00:00Z',
  pendingApproval: false,
  state: 'PUBLISHED',
};
const older = { ...first, id: olderId, body: 'older', createdAt: '2026-12-24T12:00:00Z' },
  initial: Page<PostView> = { items: [first], nextCursor: cursor, totalCount: null };
type Outcome = { ok: boolean; code?: string; post?: PostView; page?: Page<PostView> };
function deferred<T>() {
  let resolve: (v: T) => void = () => {},
    reject: (e: Error) => void = () => {};
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function settle() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}
function descendants(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(descendants);
  if (!value || typeof value !== 'object' || !('type' in value) || !('props' in value)) return [];
  const n = value as Node;
  return [n, ...descendants(n.props.children)];
}
function named(nodes: Node[], name: string) {
  const row = nodes.find((node) => typeof node.type === 'function' && node.type.name === name);
  if (!row) throw Error('Missing component ' + name);
  return row;
}
function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(textOf).join('');
  if (value && typeof value === 'object' && 'props' in value)
    return textOf((value as Node).props.children);
  return '';
}
function button(nodes: Node[], copy: string) {
  const result = nodes.find(
    (node) => node.type === 'button' && textOf(node.props.children) === copy,
  );
  if (!result) throw Error('Missing button ' + copy);
  return result;
}
const compiled = ts.transpileModule(
  readFileSync(new URL('./EventDiscussion.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
function fixture() {
  let active: string | undefined = viewer,
    slots: unknown[] = [],
    pos = 0;
  const rootSlots: unknown[] = [],
    childSlots = new Map<unknown, unknown[]>();
  const read = vi.fn<(...args: unknown[]) => Promise<Outcome>>(),
    create = vi.fn<(...args: unknown[]) => Promise<Outcome>>(),
    remove = vi.fn<(...args: unknown[]) => Promise<Outcome>>();
  const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props });
  const deps: Record<string, unknown> = {
    react: {
      useState(initial: unknown) {
        const i = pos++;
        if (!(i in slots))
          slots[i] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
        return [
          slots[i],
          (next: unknown) => {
            slots[i] =
              typeof next === 'function' ? (next as (p: unknown) => unknown)(slots[i]) : next;
          },
        ];
      },
      useRef(initial: unknown) {
        const i = pos++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i];
      },
      useEffect(callback: () => unknown) {
        callback();
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: Symbol('fragment') },
    'next/link': { default: () => null },
    '@/i18n/client': { useT: () => String },
    '@/app/(app)/PostCard': { PostCard: () => null },
    '@/app/_post/reactions': { useReactionViewer: () => active },
    './discussion-actions': {
      loadDiscussionPage: read,
      postToDiscussion: create,
      deleteOwnDiscussionEntry: remove,
      removeDiscussionEntry: remove,
    },
    '@/lib/event-discussion-receipt': {
      exactDiscussionPage,
      confirmedDiscussionPost,
      discussionText,
    },
  };
  const exports = {} as Component;
  const load = compileFunction(compiled, ['exports', 'require']) as (
    out: Component,
    req: (key: string) => unknown,
  ) => void;
  load(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected discussion dependency ' + key);
    return deps[key];
  });
  let props: Props = { eventId, viewer, standing: 'post', initial, bodyMaxChars: 5000 };
  function render() {
    slots = rootSlots;
    pos = 0;
    return descendants(exports.EventDiscussion(props));
  }
  function child(node: Node) {
    let state = childSlots.get(node.type);
    if (!state) {
      state = [];
      childSlots.set(node.type, state);
    }
    slots = state;
    pos = 0;
    return descendants((node.type as (props: Record<string, unknown>) => unknown)(node.props));
  }
  return {
    render,
    child,
    read,
    create,
    remove,
    retire() {
      active = other;
    },
    update(value: Page<PostView>) {
      props = { ...props, initial: value };
    },
  };
}
it('one signed load appends exact row provenance; retired actor hides all', async () => {
  const f = fixture(),
    result = deferred<Outcome>();
  f.read.mockReturnValueOnce(result.promise);
  const load = button(f.render(), 'events.discussion.loadMore').props.onClick as () => void;
  load();
  load();
  expect(f.read).toHaveBeenCalledExactlyOnceWith(eventId, cursor, viewer);
  result.resolve({ ok: true, page: { items: [older], nextCursor: null, totalCount: null } });
  await settle();
  const rows = f
    .render()
    .filter((n) => typeof n.type === 'function' && n.type.name === 'EntryRemoval');
  expect(rows.map((n) => [n.props.postId, n.props.origin])).toEqual([
    [firstId, undefined],
    [olderId, cursor],
  ]);
  f.retire();
  expect(f.render()).toEqual([]);
});
it('late old page cannot append into fresh current source', async () => {
  const f = fixture(),
    result = deferred<Outcome>();
  f.read.mockReturnValueOnce(result.promise);
  (button(f.render(), 'events.discussion.loadMore').props.onClick as () => void)();
  f.update({
    items: [{ ...first, body: 'new current scope' }],
    nextCursor: null,
    totalCount: null,
  });
  f.render();
  result.resolve({ ok: true, page: { items: [older], nextCursor: null, totalCount: null } });
  await settle();
  expect(
    f
      .render()
      .filter((n) => typeof n.type === 'function' && n.type.name === 'EntryRemoval')
      .map((n) => n.props.postId),
  ).toEqual([firstId]);
});
it('lost create locks exact draft and never repeats', async () => {
  const f = fixture(),
    result = deferred<Outcome>();
  f.create.mockReturnValueOnce(result.promise);
  const composer = named(f.render(), 'DiscussionComposer');
  let nodes = f.child(composer);
  (nodes.find((n) => n.type === 'textarea')?.props.onChange as (e: unknown) => void)({
    target: { value: 'Synthetic draft' },
  });
  nodes = f.child(composer);
  const submit = nodes.find((n) => n.type === 'form')?.props.onSubmit as (e: unknown) => void;
  const e = { preventDefault: () => {} };
  submit(e);
  submit(e);
  expect(f.create).toHaveBeenCalledExactlyOnceWith(eventId, 'Synthetic draft', viewer);
  result.reject(new Error('lost'));
  await settle();
  nodes = f.child(composer);
  expect(nodes.find((n) => n.type === 'textarea')?.props.value).toBe('Synthetic draft');
  expect(nodes.find((n) => n.type === 'textarea')?.props.readOnly).toBe(true);
  expect(button(nodes, 'composer.post').props.disabled).toBe(true);
  expect(named(nodes, 'ReviewDiscussion').props.eventId).toBe(eventId);
});
it('lost older removal freezes selected exact origin confirmation', async () => {
  const f = fixture();
  f.read.mockResolvedValueOnce({
    ok: true,
    page: { items: [older], nextCursor: null, totalCount: null },
  });
  (button(f.render(), 'events.discussion.loadMore').props.onClick as () => void)();
  await settle();
  const row = f
    .render()
    .find(
      (n) =>
        typeof n.type === 'function' &&
        n.type.name === 'EntryRemoval' &&
        n.props.postId === olderId,
    );
  if (!row) throw Error('Missing older row');
  let nodes = f.child(row);
  (button(nodes, 'events.discussion.deleteOwn').props.onClick as () => void)();
  nodes = f.child(row);
  const result = deferred<Outcome>();
  f.remove.mockReturnValueOnce(result.promise);
  const submit = button(nodes, 'events.discussion.deleteOwn').props.onClick as () => void;
  submit();
  submit();
  expect(f.remove).toHaveBeenCalledExactlyOnceWith(eventId, olderId, viewer, cursor);
  result.resolve({ ok: false, code: 'DISCUSSION_WRITE_UNCONFIRMED' });
  await settle();
  nodes = f.child(row);
  expect(button(nodes, 'events.discussion.deleteOwn').props.disabled).toBe(true);
  expect(button(nodes, 'events.discussion.keep').props.disabled).toBe(true);
  expect(named(nodes, 'ReviewDiscussion').props.eventId).toBe(eventId);
});
