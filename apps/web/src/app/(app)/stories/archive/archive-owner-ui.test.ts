import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { appendOwnStoryArchive } from '@/lib/story-archive-receipt';
import type { Audience, StoryView, StoryHighlightView } from '@/lib/types';
const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const story: StoryView = {
  id: '33333333-3333-4333-8333-333333333333',
  authorId: owner,
  authorHandle: 'fixture.owner',
  authorDisplayName: 'Fixture Owner',
  kind: 'TEXT',
  audience: 'FRIENDS',
  viewerHasViewed: false,
  createdAt: '2026-12-27T00:00:00Z',
  expiresAt: '2026-12-28T00:00:00Z',
  textBody: 'Synthetic private story',
};
const highlight: StoryHighlightView = {
  id: '44444444-4444-4444-8444-444444444444',
  ownerId: owner,
  title: 'Synthetic private highlight',
  position: 0,
  audience: 'FRIENDS',
  storyCount: 0,
  createdAt: story.createdAt,
  updatedAt: story.createdAt,
};
type ArchiveReceipt = Awaited<
  ReturnType<typeof import('./story-archive-reads').readOwnStoryArchive>
>;
type Props = {
  children?: ReactNode;
  onClick?: () => void;
  onRetry?: () => void;
  highlights?: StoryHighlightView[] | null;
  disabled?: boolean;
  'aria-label'?: string;
  onCreate?: (title: string, audience: Audience) => void;
  onAdd?: (id: string) => void;
  beginScopedWrite?: () => boolean;
  finishRemoval?: (receipt: import('./highlight-remove-action').HighlightRemoveReceipt) => void;
  onClose?: () => void;
  reviewRequired?: boolean;
  count?: number;
  busy?: boolean;
  status?: string | null;
  value?: string;
  onChange?: (event: { target: { value: string } }) => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
  highlight?: StoryHighlightView;
  onMove?: (delta: number) => void;
};
const source = ts.transpileModule(
  readFileSync(new URL('./ArchiveManager.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
function find(
  element: ReactNode,
  match: (e: ReactElement<Props>) => boolean,
): ReactElement<Props> | undefined {
  if (!isValidElement<Props>(element)) return undefined;
  if (match(element)) return element;
  const children: ReactNode[] = Array.isArray(element.props.children)
    ? (element.props.children as ReactNode[])
    : [element.props.children];
  for (const child of children) {
    const hit = find(child, match);
    if (hit) return hit;
  }
}
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function fixture(
  rows: StoryView[] = [story],
  highlights: StoryHighlightView[] | null = [highlight],
) {
  let viewer = owner,
    cursor = 0;
  const slots: unknown[] = [];
  let effect: (() => void | (() => void)) | undefined;
  const read = vi.fn<(owner: string, cursor?: string) => Promise<ArchiveReceipt>>();
  const list = vi.fn<typeof import('./story-archive-reads').readOwnHighlights>();
  const writes = vi.fn();
  const create = vi.fn<typeof import('./highlight-create-action').createOwnHighlight>();
  const add = vi.fn<typeof import('./highlight-add-action').addOwnHighlightSelection>();
  const update = vi.fn<typeof import('./highlight-update-action').updateOwnHighlightField>();
  const reorder = vi.fn<typeof import('./highlight-reorder-action').reorderOwnHighlights>();
  const removeHighlight = vi.fn<typeof import('./highlight-delete-action').deleteOwnHighlight>();
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useRef(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i];
      },
      useState(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (next: unknown) => {
            slots[i] =
              typeof next === 'function' ? (next as (prior: unknown) => unknown)(slots[i]) : next;
          },
        ];
      },
      useId() {
        return 'fixture-' + cursor++;
      },
      useEffect(run: () => void | (() => void)) {
        effect = run;
      },
      useTransition() {
        return [
          false,
          (run: () => Promise<void>) => {
            void run();
          },
        ];
      },
    },
    'next/link': {
      __esModule: true,
      default: ({ children, ...props }: { children?: ReactNode; href: string }) =>
        createElement('a', props, children),
    },
    '@/app/_post/reactions': { useReactionViewer: () => viewer },
    '@/lib/story-archive-receipt': { appendOwnStoryArchive },
    '@/i18n/client': { useLocale: () => ({ t: (key: string) => key, formatLocale: 'en-IN' }) },
    '@/lib/format': { absoluteTime: () => 'Synthetic date' },
    '../../../_ui/Dialog': { Dialog: () => null },
    '../../../_stories/StoryThumb': {
      StoryThumb: ({ text }: { text?: string }) => jsx('span', { children: text }),
    },
    './story-archive-reads': {
      readOwnStoryArchive: read,
      readOwnHighlights: list,
      readOwnHighlight: vi.fn(),
    },
    './highlight-create-action': { createOwnHighlight: create },
    './highlight-add-action': { addOwnHighlightSelection: add },
    './highlight-remove-action': { removeOwnHighlightStory: vi.fn() },
    './highlight-update-action': { updateOwnHighlightField: update },
    './highlight-reorder-action': { reorderOwnHighlights: reorder },
    './highlight-delete-action': { deleteOwnHighlight: removeHighlight },
  };
  const target = {} as typeof import('./ArchiveManager');
  (
    compileFunction(source, ['exports', 'require']) as (
      out: typeof target,
      require: (name: string) => unknown,
    ) => void
  )(target, (name) => {
    if (!(name in deps)) throw Error('Unknown synthetic archive dependency');
    return deps[name];
  });
  function render() {
    cursor = 0;
    return target.ArchiveManager({
      ownerId: owner,
      initialStories: rows,
      initialCursor: 'current_cursor',
      initialHighlights: highlights,
    });
  }
  function managed() {
    const manager = find(render(), (e) => typeof e.props.beginScopedWrite === 'function');
    if (!manager || typeof manager.type !== 'function')
      throw Error('Missing synthetic highlight manager');
    return (manager.type as (props: Props) => ReactNode)(manager.props);
  }
  function row() {
    const selected = find(managed(), (e) => e.props.highlight?.id === highlight.id);
    if (!selected || typeof selected.type !== 'function')
      throw Error('Missing synthetic highlight row');
    return (selected.type as (props: Props) => ReactNode)(selected.props);
  }
  return {
    render,
    row,
    managed,
    read,
    list,
    writes,
    create,
    add,
    update,
    reorder,
    removeHighlight,
    select: () =>
      find(
        render(),
        (e) => e.props['aria-label'] === 'stories.archive.storyLabel',
      )?.props.onClick?.(),
    management: () => find(render(), (e) => typeof e.props.beginScopedWrite === 'function')?.props,
    dialog: () => find(render(), (e) => typeof e.props.onCreate === 'function')?.props,
    hydrate: () => effect?.(),
    viewer: (id: string) => {
      viewer = id;
    },
    html: () => renderToStaticMarkup(render()),
    next: () =>
      find(render(), (e) => e.type === 'button' && e.props.children === 'stories.loadMore')?.props
        .onClick,
    retryHighlights: () =>
      find(render(), (e) => typeof e.props.onRetry === 'function')?.props.onRetry,
  };
}
async function settle() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}
it('SSR action disabled, current mounted exact continuation and permanent old owner/late receipt retirement', async () => {
  const f = fixture(),
    pending = deferred<ArchiveReceipt>();
  f.read.mockReturnValueOnce(pending.promise);
  expect(f.html()).toContain('Synthetic private story');
  expect(f.html()).toContain('Synthetic private highlight');
  expect(f.html()).toContain('<fieldset disabled=""');
  f.next()?.();
  expect(f.read).not.toHaveBeenCalled();
  f.hydrate();
  const old = f.next();
  old?.();
  old?.();
  expect(f.read).toHaveBeenCalledExactlyOnceWith(owner, 'current_cursor');
  f.viewer(other);
  expect(f.html()).not.toContain('Synthetic private');
  pending.resolve({ kind: 'ready', owner, value: { items: [], nextCursor: null } });
  await settle();
  f.viewer(owner);
  expect(f.html()).not.toContain('Synthetic private');
  expect(f.html()).toContain('stories.archive.loadError');
  old?.();
  expect(f.read).toHaveBeenCalledTimes(1);
  expect(f.writes).not.toHaveBeenCalled();
});
it('empty with genuine cursor is not exhaustion; explicit owner lets empty initial own highlights outage retry', async () => {
  const f = fixture([], null);
  f.list.mockResolvedValueOnce({ kind: 'ready', owner, value: [highlight] });
  expect(f.html()).not.toContain('stories.archive.emptyTitle');
  expect(f.html()).toContain('stories.loadMore');
  expect(f.html()).toContain('stories.highlights.loadError');
  f.hydrate();
  f.retryHighlights()?.();
  await settle();
  expect(f.list).toHaveBeenCalledExactlyOnceWith(owner);
  // The synthetic flat hook fixture cannot model dynamic child mounts; inspect the exact
  // management component props and stable rendered selected target instead of its input draft.
  expect(find(f.render(), (e) => typeof e.props.onRetry === 'function')?.props.highlights).toEqual([
    highlight,
  ]);
  expect(f.html()).toContain('/stories/highlights/' + highlight.id);
  expect(f.html()).not.toContain('stories.highlights.loadError');
});
it('server current owner unavailable retires old private rows, no stale replay', async () => {
  const f = fixture();
  f.read.mockResolvedValueOnce({ kind: 'retired' });
  f.html();
  f.hydrate();
  const old = f.next();
  old?.();
  await settle();
  expect(f.html()).not.toContain('Synthetic private');
  expect(f.html()).toContain('stories.archive.loadError');
  old?.();
  expect(f.read).toHaveBeenCalledTimes(1);
});

it('one current selected create, immutable unknown draft lock and no stale duplicate callback', async () => {
  const f = fixture();
  const pending =
    deferred<Awaited<ReturnType<typeof import('./highlight-create-action').createOwnHighlight>>>();
  f.create.mockReturnValueOnce(pending.promise);
  f.html();
  f.hydrate();
  f.select();
  const old = f.dialog();
  old?.onCreate?.('Fixture title', 'FRIENDS');
  old?.onCreate?.('Changed stale title', 'PUBLIC');
  expect(f.create).toHaveBeenCalledExactlyOnceWith({
    owner,
    title: 'Fixture title',
    audience: 'FRIENDS',
    storyIds: [story.id],
  });
  expect(f.dialog()?.busy).toBe(true);
  pending.resolve({ kind: 'unconfirmed' });
  await settle();
  expect(f.dialog()?.busy).toBe(false);
  expect(f.dialog()?.reviewRequired).toBe(true);
  expect(f.dialog()?.count).toBe(1);
  expect(f.dialog()?.status).toBe('stories.highlights.createUnconfirmed');
  expect(f.html()).toContain('stories.highlights.reviewArchive');
  old?.onCreate?.('Fixture title', 'FRIENDS');
  expect(f.create).toHaveBeenCalledTimes(1);
  expect(f.writes).not.toHaveBeenCalled();
});
it('confirmed exact detail with unavailable independent list does not fabricate whole highlights list', async () => {
  const f = fixture([story], null);
  f.create.mockResolvedValueOnce({ kind: 'confirmed', highlight, items: null });
  f.html();
  f.hydrate();
  f.select();
  f.dialog()?.onCreate?.('Fixture title', 'FRIENDS');
  await settle();
  expect(f.dialog()?.count).toBe(0);
  expect(f.dialog()?.reviewRequired).toBe(false);
  expect(f.html()).toContain('stories.highlights.created');
  expect(f.html()).toContain('stories.highlights.loadError');
  expect(f.html()).not.toContain('/stories/highlights/' + highlight.id);
});

it('one immutable selected existing highlight add, review partial without replay or unrelated writes', async () => {
  const f = fixture();
  const pending =
    deferred<
      Awaited<ReturnType<typeof import('./highlight-add-action').addOwnHighlightSelection>>
    >();
  f.add.mockReturnValueOnce(pending.promise);
  f.html();
  f.hydrate();
  f.select();
  const old = f.dialog();
  old?.onAdd?.(highlight.id);
  old?.onAdd?.(highlight.id);
  old?.onCreate?.('Stale competing create', 'PUBLIC');
  expect(f.add).toHaveBeenCalledExactlyOnceWith({
    owner,
    highlightId: highlight.id,
    storyIds: [story.id],
  });
  expect(f.create).not.toHaveBeenCalled();
  pending.resolve({ kind: 'review', confirmedCount: 0 });
  await settle();
  expect(f.dialog()?.reviewRequired).toBe(true);
  expect(f.dialog()?.busy).toBe(false);
  expect(f.dialog()?.count).toBe(1);
  expect(f.dialog()?.status).toBe('stories.highlights.addPartial');
  old?.onAdd?.(highlight.id);
  expect(f.add).toHaveBeenCalledTimes(1);
  expect(f.writes).not.toHaveBeenCalled();
});

it('selected row operation shares exact synchronous owner lock and unknown removal retires all old action callbacks', () => {
  const f = fixture();
  f.html();
  f.hydrate();
  f.select();
  const old = f.dialog(),
    management = f.management();
  expect(management?.beginScopedWrite?.()).toBe(true);
  expect(management?.beginScopedWrite?.()).toBe(false);
  old?.onAdd?.(highlight.id);
  old?.onCreate?.('Unrelated title', 'PUBLIC');
  expect(f.add).not.toHaveBeenCalled();
  expect(f.create).not.toHaveBeenCalled();
  management?.finishRemoval?.({ kind: 'review' });
  expect(f.html()).toContain('stories.highlights.removeUnconfirmed');
  expect(f.html()).toContain('stories.highlights.reviewArchive');
  expect(f.html()).toContain('<fieldset disabled=""');
  expect(management?.beginScopedWrite?.()).toBe(false);
});

it('confirmed audience update preserves unrelated unsaved title and original field baseline', async () => {
  const f = fixture();
  const changed = { ...highlight, audience: 'PUBLIC' as const, title: 'Fresh other-device title' };
  f.update
    .mockResolvedValueOnce({
      kind: 'confirmed',
      detail: { highlight: changed, stories: [] },
      items: [changed],
    })
    .mockResolvedValueOnce({ kind: 'review' });
  f.html();
  f.hydrate();
  find(f.row(), (e) => e.type === 'input')?.props.onChange?.({
    target: { value: 'My unsaved title' },
  });
  find(f.row(), (e) => e.type === 'select')?.props.onChange?.({ target: { value: 'PUBLIC' } });
  expect(f.update).toHaveBeenCalledExactlyOnceWith({
    owner,
    highlightId: highlight.id,
    field: 'audience',
    expected: 'FRIENDS',
    value: 'PUBLIC',
  });
  await settle();
  expect(find(f.row(), (e) => e.type === 'input')?.props.value).toBe('My unsaved title');
  expect(find(f.row(), (e) => e.type === 'select')?.props.value).toBe('PUBLIC');
  find(f.row(), (e) => e.type === 'form')?.props.onSubmit?.({ preventDefault: () => {} });
  expect(f.update).toHaveBeenNthCalledWith(2, {
    owner,
    highlightId: highlight.id,
    field: 'title',
    expected: highlight.title,
    value: 'My unsaved title',
  });
  await settle();
  expect(f.html()).toContain('stories.highlights.updateUnconfirmed');
  expect(find(f.row(), (e) => e.type === 'input')?.props.value).toBe('My unsaved title');
});

it('one current complete reorder captures baseline and desired, unknown keeps prior order and locks stale callbacks', async () => {
  const second = {
    ...highlight,
    id: '55555555-5555-4555-8555-555555555555',
    title: 'Second fixture',
    position: 1,
  };
  const f = fixture([story], [highlight, second]);
  const pending =
    deferred<
      Awaited<ReturnType<typeof import('./highlight-reorder-action').reorderOwnHighlights>>
    >();
  f.reorder.mockReturnValueOnce(pending.promise);
  f.html();
  f.hydrate();
  const move = find(f.managed(), (e) => e.props.highlight?.id === highlight.id)?.props.onMove;
  move?.(1);
  move?.(1);
  expect(f.reorder).toHaveBeenCalledExactlyOnceWith({
    owner,
    baseline: [highlight.id, second.id],
    desired: [second.id, highlight.id],
  });
  pending.resolve({ kind: 'review' });
  await settle();
  expect(f.management()?.highlights).toEqual([highlight, second]);
  expect(f.html()).toContain('stories.highlights.reorderUnconfirmed');
  expect(f.html()).toContain('stories.highlights.reviewArchive');
  move?.(1);
  expect(f.reorder).toHaveBeenCalledTimes(1);
});

it('explicit selected delete confirmation captures immutable current own row, stale callback cannot replay uncertain result', async () => {
  const f = fixture();
  const pending =
    deferred<Awaited<ReturnType<typeof import('./highlight-delete-action').deleteOwnHighlight>>>();
  f.removeHighlight.mockReturnValueOnce(pending.promise);
  f.html();
  f.hydrate();
  find(
    f.row(),
    (e) => e.type === 'button' && e.props.children === 'stories.highlights.delete',
  )?.props.onClick?.();
  const confirm = find(
    f.row(),
    (e) => e.type === 'button' && e.props.children === 'stories.highlights.confirmDelete',
  );
  expect(confirm).toBeDefined();
  expect(f.removeHighlight).not.toHaveBeenCalled();
  confirm?.props.onClick?.();
  confirm?.props.onClick?.();
  expect(f.removeHighlight).toHaveBeenCalledExactlyOnceWith({
    owner,
    highlightId: highlight.id,
    expected: {
      title: highlight.title,
      audience: 'FRIENDS',
      storyCount: 0,
      coverStoryId: null,
      updatedAt: highlight.updatedAt,
    },
  });
  pending.resolve({ kind: 'review' });
  await settle();
  expect(f.html()).toContain('stories.highlights.deleteUnconfirmed');
  expect(f.html()).toContain('stories.highlights.reviewArchive');
  expect(f.management()?.highlights).toEqual([highlight]);
  confirm?.props.onClick?.();
  expect(f.removeHighlight).toHaveBeenCalledTimes(1);
});

it('current own archive row has distinct exact view link after mount, never an old owner navigation', () => {
  const f = fixture();
  expect(f.html()).not.toContain('/stories/view/' + story.id);
  f.hydrate();
  expect(f.html()).toContain('href="/stories/view/' + story.id + '"');
  expect(f.html()).toContain('stories.archive.viewStoryLabel: ' + story.textBody);
  expect(f.html()).toContain('stories.archive.viewStory');
  f.select();
  expect(f.dialog()?.count).toBe(1);
  expect(f.html()).toContain('href="/stories/view/' + story.id + '"');
  f.viewer(other);
  expect(f.html()).not.toContain('/stories/view/' + story.id);
  expect(f.html()).not.toContain(story.textBody);
});
