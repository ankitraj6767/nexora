import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { storyArchiveOwner } from '@/lib/story-archive-receipt';
import { canonicalInboxBefore } from '@/lib/inbox-navigation';
import type { StoryView } from '@/lib/types';
const owner = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222';
const first: StoryView = {
  id: '33333333-3333-4333-8333-333333333333',
  authorId: owner,
  authorHandle: 'fixture.owner',
  authorDisplayName: 'Fixture owner',
  kind: 'TEXT',
  audience: 'FRIENDS',
  viewerHasViewed: false,
  viewCount: 0,
  createdAt: '2026-12-27T00:00:00Z',
  expiresAt: '2026-12-28T00:00:00Z',
  textBody: 'Selected private story',
};
const second: StoryView = {
  ...first,
  id: '44444444-4444-4444-8444-444444444444',
  textBody: 'Other own story',
};
type Receipt = Awaited<ReturnType<typeof import('./story-delete-action').deleteOwnStory>>;
type Props = {
  children?: ReactNode;
  onClick?: () => void;
  title?: string;
  description?: string;
  open?: boolean;
  role?: string;
};
const Dialog = ({
  children,
  open,
  description,
}: {
  children?: ReactNode;
  open?: boolean;
  description?: string;
}) => (open ? jsx('section', { children: [description, children] }) : null);
const source = ts.transpileModule(
  readFileSync(new URL('./StoryViewer.tsx', import.meta.url), 'utf8'),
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
  predicate: (element: ReactElement<Props>) => boolean,
): ReactElement<Props> | undefined {
  if (!isValidElement<Props>(element)) return undefined;
  if (predicate(element)) return element;
  const children: ReactNode[] = Array.isArray(element.props.children)
    ? (element.props.children as ReactNode[])
    : [element.props.children];
  for (const child of children) {
    const matched = find(child, predicate);
    if (matched) return matched;
  }
}
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function fixture(frames: StoryView[] = [first, second], viewerId = owner) {
  let active = viewerId,
    cursor = 0;
  const slots: unknown[] = [];
  const pending: (() => void)[] = [];
  type Effect = { deps: unknown[]; cleanup?: () => void };
  const action = vi.fn<typeof import('./story-delete-action').deleteOwnStory>(),
    mark = vi.fn(),
    track = vi.fn(),
    push = vi.fn();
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
      useEffect(run: () => void | (() => void), deps: unknown[]) {
        const i = cursor++;
        const old = slots[i] as Effect | undefined;
        if (deps.length === old?.deps.length && deps.every((v, j) => Object.is(v, old.deps[j])))
          return;
        pending.push(() => {
          old?.cleanup?.();
          const cleanup = run();
          slots[i] = {
            deps,
            cleanup: typeof cleanup === 'function' ? cleanup : undefined,
          } satisfies Effect;
        });
      },
    },
    'next/navigation': { useRouter: () => ({ push }) },
    '@/app/(app)/ReportDialog': { ReportDialog: () => null },
    '@/lib/format': { relativeTime: () => 'Synthetic time' },
    '../../stories-actions': { markStoryViewed: mark },
    '../../VideoPlayer': { VideoPlayer: () => null },
    '@/i18n/client': { useLocale: () => ({ t: (key: string) => key }) },
    './StoryViewersDialog': {
      StoryViewersDialog: ({
        owner,
        storyId,
        createdAt,
        onClose,
      }: {
        owner: string;
        storyId: string;
        createdAt: string;
        onClose: () => void;
      }) =>
        jsx('section', {
          'data-selected-owner': owner,
          'data-selected-story': storyId,
          'data-selected-time': createdAt,
          children: jsx('button', { onClick: onClose, children: 'fixture.closeViewers' }),
        }),
    },
    './StoryStickers': { StoryStickers: () => null },
    './StoryInteractions': { StoryInteractions: () => null },
    '../../../_analytics/AnalyticsProvider': { useAnalytics: () => ({ track }) },
    '../../../_data-saver/DataSaverProvider': { useDataSaver: () => false },
    '@/app/_post/reactions': { useReactionViewer: () => active },
    '@/lib/story-archive-receipt': { storyArchiveOwner },
    '@/lib/inbox-navigation': { canonicalInboxBefore },
    '../../../_ui/Dialog': { Dialog },
    './story-delete-action': { deleteOwnStory: action },
  };
  const moduleTarget = {} as typeof import('./StoryViewer');
  (
    compileFunction(source, ['exports', 'require']) as (
      out: typeof moduleTarget,
      req: (name: string) => unknown,
    ) => void
  )(moduleTarget, (name) => {
    if (!(name in deps)) throw Error('Unexpected synthetic story viewer dependency');
    return deps[name];
  });
  function render() {
    cursor = 0;
    const tree = moduleTarget.StoryViewer({ frames, viewerId });
    pending.splice(0).forEach((run) => run());
    return tree;
  }
  return {
    action,
    mark,
    track,
    push,
    render,
    html: () => renderToStaticMarkup(render()),
    viewer: (id: string) => {
      active = id;
    },
    button: (label: string) =>
      find(render(), (e) => e.type === 'button' && e.props.children === label)?.props,
    dialog: () => find(render(), (e) => e.type === Dialog)?.props,
  };
}
async function settle() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}
it('only mounted own current selected story action; explicit cancel no write; one immutable attempt removes stale frame and controls', async () => {
  const f = fixture(),
    pending = deferred<Receipt>();
  f.action.mockReturnValueOnce(pending.promise);
  expect(
    find(f.render(), (e) => e.type === 'button' && e.props.children === 'stories.deleteStory'),
  ).toBeUndefined();
  f.button('stories.deleteStory')?.onClick?.();
  expect(f.dialog()?.description).toBe('stories.deleteStoryDetail');
  f.button('common.cancel')?.onClick?.();
  expect(f.action).not.toHaveBeenCalled();
  expect(f.html()).toContain(first.textBody);
  const oldNext = f.button('common.next');
  f.button('stories.deleteStory')?.onClick?.();
  oldNext?.onClick?.();
  expect(f.html()).toContain(first.textBody);
  const confirm = f.button('stories.deleteStoryConfirm');
  confirm?.onClick?.();
  confirm?.onClick?.();
  expect(f.action).toHaveBeenCalledExactlyOnceWith({
    owner,
    storyId: first.id,
    createdAt: first.createdAt,
    kind: first.kind,
  });
  expect(f.html()).not.toContain(first.textBody);
  expect(f.html()).not.toContain(second.textBody);
  expect(f.html()).toContain('stories.deletingStory');
  oldNext?.onClick?.();
  expect(f.push).not.toHaveBeenCalled();
  pending.resolve({ kind: 'review' });
  await settle();
  expect(f.html()).toContain('stories.storyDeleteUnconfirmed');
  expect(f.html()).toContain('href="/stories/archive"');
  expect(f.html()).not.toContain(first.textBody);
  confirm?.onClick?.();
  expect(f.action).toHaveBeenCalledTimes(1);
  expect(f.mark).toHaveBeenCalledTimes(1);
});
it('retired current actor discards stale confirmation and never exposes old private frame or fake deletion', () => {
  const f = fixture();
  f.render();
  f.button('stories.deleteStory')?.onClick?.();
  const confirm = f.button('stories.deleteStoryConfirm');
  f.viewer(other);
  expect(f.html()).toContain('stories.storyScopeChanged');
  expect(f.html()).not.toContain(first.textBody);
  confirm?.onClick?.();
  f.viewer(owner);
  expect(f.html()).toContain('stories.storyScopeChanged');
  expect(f.action).not.toHaveBeenCalled();
});
it('another visible story never offers own delete; exact confirmed own deletion shows no stale frame and current review', async () => {
  const foreign = fixture([{ ...first, authorId: other, viewCount: undefined }], owner);
  foreign.render();
  expect(foreign.button('stories.deleteStory')).toBeUndefined();
  expect(foreign.button('stories.viewers')).toBeUndefined();
  const own = fixture();
  own.action.mockResolvedValueOnce({ kind: 'confirmed' });
  own.render();
  own.button('stories.deleteStory')?.onClick?.();
  own.button('stories.deleteStoryConfirm')?.onClick?.();
  await settle();
  expect(own.html()).toContain('stories.storyDeleted');
  expect(own.html()).not.toContain(first.textBody);
  expect(own.button('stories.deleteStory')).toBeUndefined();
});

it('own viewers action binds selected current frame, blocks stale next/delete and retires both after account replacement', () => {
  const f = fixture();
  expect(
    find(f.render(), (e) => e.type === 'button' && e.props.children === 'stories.viewers'),
  ).toBeUndefined();
  const next = f.button('common.next'),
    deleteStory = f.button('stories.deleteStory');
  f.button('stories.viewers')?.onClick?.();
  expect(f.html()).toContain(`data-selected-owner="${owner}"`);
  expect(f.html()).toContain(`data-selected-story="${first.id}"`);
  expect(f.html()).toContain(`data-selected-time="${first.createdAt}"`);
  next?.onClick?.();
  deleteStory?.onClick?.();
  expect(f.html()).toContain(first.textBody);
  expect(f.html()).not.toContain('stories.deleteStoryDetail');
  f.viewer(other);
  expect(f.html()).not.toContain('data-selected-story');
  expect(f.html()).not.toContain(first.textBody);
  f.viewer(owner);
  expect(f.html()).toContain('stories.storyScopeChanged');
  expect(f.html()).not.toContain('data-selected-story');
  expect(f.action).not.toHaveBeenCalled();
});
