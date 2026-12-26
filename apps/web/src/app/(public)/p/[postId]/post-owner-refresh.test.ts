import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import type { ReactElement } from 'react';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { confirmedPostEditReceipt } from '@/lib/post-edit-receipt';
import { confirmedArchiveReceipt } from '@/lib/post-lifecycle-receipt';
const viewer = '44444444-4444-4444-8444-444444444444';

const source = ts.transpileModule(
  readFileSync(new URL('./PostOwnerActions.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'PostOwnerActions.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;

// A small hook fixture lets us explicitly separate the async action callback from the
// next committed render. The real browser witness still proves actual Next Flight behavior.
function fixture() {
  const state: unknown[] = [];
  let cursor = 0;
  let effects: (() => void)[] = [];
  const refresh = vi.fn();
  const accept = vi.fn();
  const router = { refresh };
  const archive = vi.fn();
  const remove = vi.fn();
  const location = { reload: vi.fn(), assign: vi.fn() };
  let continuation: Promise<void> | undefined;
  let pending = false;
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useState(initial: unknown) {
        const i = cursor++;
        if (!(i in state)) state[i] = initial;
        return [
          state[i],
          (next: unknown) => {
            state[i] = next;
          },
        ];
      },
      useRef(initial: unknown) {
        const i = cursor++;
        if (!(i in state)) state[i] = { current: initial };
        return state[i];
      },
      useEffect(effect: () => void) {
        effects.push(effect);
      },
      useTransition: () => [
        pending,
        (fn: () => Promise<void>) => {
          pending = true;
          continuation = fn().finally(() => {
            pending = false;
          });
        },
      ],
    },
    'next/navigation': { useRouter: () => router },
    '@/lib/feelings': {},
    '@/i18n/client': { useT: () => (key: string) => key },
    '@/app/_ui/Dialog': {},
    '@/app/_post/post-actions': { setPostArchived: archive },
    '@/app/_post/reactions': { useReactionViewer: () => viewer },
    '@/lib/post-edit-receipt': { confirmedPostEditReceipt },
    '@/lib/post-lifecycle-receipt': { confirmedArchiveReceipt },
    './comment-actions': { deletePost: remove },
    './PostEditProjection': { usePostEditProjection: () => ({ accept, receipt: null }) },
  };
  const exports = {} as typeof import('./PostOwnerActions');
  const load = compileFunction(source, ['exports', 'require', 'window']) as (
    exports: typeof import('./PostOwnerActions'),
    require: (name: string) => unknown,
    window: { location: typeof location },
  ) => void;
  load(
    exports,
    (name: string) => {
      if (!(name in dependencies)) throw new Error(`Unexpected dependency ${name}`);
      return dependencies[name];
    },
    { location },
  );
  function render(postId = 'post-one', authorPageId?: string) {
    cursor = 0;
    effects = [];
    const tree = exports.PostOwnerActions({
      postId,
      viewerId: viewer,
      authorPageId,
      postState: 'PUBLISHED',
      body: 'original',
      feelings: [],
    });
    const nodes: ReactElement<Record<string, unknown>>[] = [];
    function visit(node: unknown) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node || typeof node !== 'object' || !('props' in node)) return;
      const element = node as ReactElement<Record<string, unknown>>;
      nodes.push(element);
      visit(element.props.children);
    }
    visit(tree);
    function control(label: string) {
      const el = nodes.find(
        (element) =>
          element.type === 'button' &&
          (element.props.children === label ||
            (typeof element.props.children === 'object' &&
              element.props.children !== null &&
              'props' in element.props.children &&
              (element.props.children as ReactElement<{ children: unknown }>).props.children ===
                label)),
      );
      if (!el) throw Error(`Missing actual control ${label}`);
      return el.props;
    }
    return {
      control,
      click: (label: string) => (control(label).onClick as () => void)(),
      commit: () => effects.forEach((effect) => effect()),
      open: () =>
        (
          nodes.find(
            (element) => element.type === 'button' && element.props.children === 'editPost.open',
          )?.props.onClick as () => void
        )(),
      dialog: nodes.find(
        (element) => typeof element.type === 'function' && element.type.name === 'EditPostDialog',
      )!,
    };
  }
  return { render, refresh, accept, archive, remove, location, wait: () => continuation };
}

it('commits the accepted receipt and closes the dialog before one separate refresh, including duplicate effect runs', () => {
  const f = fixture();
  const initial = f.render();
  initial.commit();
  initial.open();
  const editing = f.render();
  editing.commit();
  expect(editing.dialog.props.open).toBe(true);
  const post = {
    id: 'post-one',
    authorId: viewer,
    isOwn: true,
    state: 'PUBLISHED',
    entities: [],
    body: 'edited',
    editedAt: '2026-12-25T00:00:00Z',
  };
  (editing.dialog.props.onSaved as (post: unknown) => void)(post);
  expect(f.accept).toHaveBeenCalledExactlyOnceWith(post);
  expect(f.refresh).not.toHaveBeenCalled();
  const confirmed = f.render();
  expect(confirmed.dialog.props.open).toBe(false);
  expect(f.refresh).not.toHaveBeenCalled();
  confirmed.commit();
  confirmed.commit();
  f.render().commit();
  expect(f.refresh).toHaveBeenCalledTimes(1);
});

it('does not refresh another post after an old receipt arrives', () => {
  const f = fixture();
  f.render().open();
  const editing = f.render();
  (editing.dialog.props.onSaved as (post: unknown) => void)({
    id: 'post-one',
    authorId: viewer,
    state: 'PUBLISHED',
    entities: [],
    body: 'edited',
    isOwn: true,
    editedAt: '2026-12-25T00:00:00Z',
  });
  f.render('post-two').commit();
  expect(f.refresh).not.toHaveBeenCalled();
});

it('keeps the dialog open when a generic ok response lacks the exact current author receipt', () => {
  const f = fixture();
  f.render().open();
  const editing = f.render();
  expect(
    (editing.dialog.props.onSaved as (post: unknown) => boolean)({
      id: 'post-one',
      isOwn: true,
      editedAt: '2026-12-25T00:00:00Z',
    }),
  ).toBe(false);
  expect(f.render().dialog.props.open).toBe(true);
  expect(f.accept).not.toHaveBeenCalled();
  expect(f.refresh).not.toHaveBeenCalled();
});

it('accepts a verified own page edit receipt with only the expected page byline, not an invented actor identity', () => {
  const f = fixture();
  const pageId = '55555555-5555-4555-8555-555555555555';
  f.render('post-one', pageId).open();
  const editing = f.render('post-one', pageId);
  const value = {
    id: 'post-one',
    isOwn: true,
    state: 'PUBLISHED',
    entities: [],
    body: 'edited',
    authorPage: { pageId, slug: 'synthetic', name: 'Synthetic' },
    editedAt: '2026-12-25T00:00:00Z',
  };
  expect((editing.dialog.props.onSaved as (post: unknown) => boolean)(value)).toBe(true);
  expect(f.accept).toHaveBeenCalledExactlyOnceWith(value);
  expect(f.render('post-one', pageId).dialog.props.open).toBe(false);
});

const lifecyclePostId = '66666666-6666-4666-8666-666666666666';
it('only an exact archive state receipt triggers the fresh authorized read and suppresses repeated taps', async () => {
  const f = fixture();
  const initial = f.render(lifecyclePostId);
  initial.commit();
  f.archive.mockResolvedValueOnce({
    ok: true,
    post: {
      id: lifecyclePostId,
      authorId: viewer,
      isOwn: true,
      archivedAt: '2026-12-25T00:00:00Z',
    },
  });
  initial.click('post.archive');
  initial.click('post.archive');
  await f.wait();
  expect(f.archive).toHaveBeenCalledExactlyOnceWith(lifecyclePostId, true, viewer, undefined);
  expect(f.location.reload).toHaveBeenCalledOnce();
  expect(f.refresh).not.toHaveBeenCalled();
});

it('an unconfirmed archive is locked and only a read-only review is offered', async () => {
  const f = fixture();
  const initial = f.render(lifecyclePostId);
  initial.commit();
  f.archive.mockResolvedValueOnce({
    ok: true,
    post: { id: lifecyclePostId, authorId: viewer, isOwn: true },
  });
  initial.click('post.archive');
  await f.wait();
  const settled = f.render(lifecyclePostId);
  expect(settled.control('post.archive').disabled).toBe(true);
  expect(f.location.reload).not.toHaveBeenCalled();
  settled.click('post.archive');
  expect(f.archive).toHaveBeenCalledOnce();
  settled.click('post.reviewPost');
  expect(f.location.reload).toHaveBeenCalledOnce();
});

it('irreversible deletion keeps two-step confirmation and leaves only after the exact action receipt', async () => {
  const f = fixture();
  const initial = f.render(lifecyclePostId);
  initial.commit();
  initial.click('post.delete');
  expect(f.remove).not.toHaveBeenCalled();
  f.remove.mockResolvedValueOnce({ ok: true });
  const confirmation = f.render(lifecyclePostId);
  confirmation.click('post.delete');
  await f.wait();
  expect(f.remove).toHaveBeenCalledExactlyOnceWith(lifecyclePostId, viewer);
  expect(f.location.assign).toHaveBeenCalledExactlyOnceWith('/feed');
});

it('a lost irreversible deletion stays for current read; neither replay nor navigation is inferred', async () => {
  const f = fixture();
  const initial = f.render(lifecyclePostId);
  initial.commit();
  initial.click('post.delete');
  f.remove.mockResolvedValueOnce({ ok: false, code: 'POST_LIFECYCLE_UNCONFIRMED' });
  f.render(lifecyclePostId).click('post.delete');
  await f.wait();
  const unknown = f.render(lifecyclePostId);
  expect(unknown.control('post.delete').disabled).toBe(true);
  expect(f.location.assign).not.toHaveBeenCalled();
  unknown.click('post.delete');
  expect(f.remove).toHaveBeenCalledOnce();
  unknown.click('post.reviewPost');
  expect(f.location.reload).toHaveBeenCalledOnce();
});
