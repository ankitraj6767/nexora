import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { PostView } from '@/lib/types';
import * as receipts from './post-reshare-receipt';

const viewer = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222',
  postId = '33333333-3333-4333-8333-333333333333',
  created = '44444444-4444-4444-8444-444444444444';
const post = {
  id: postId,
  kind: 'TEXT',
  allowReshare: true,
  state: 'PUBLISHED',
  pendingApproval: false,
} as PostView;
const source = ts.transpileModule(
  readFileSync(new URL('./ShareDialog.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
type Props = {
  children?: ReactNode;
  value?: string;
  disabled?: boolean;
  readOnly?: boolean;
  href?: string;
  onClick?: () => void;
  onChange?: (event: { target: { value: string } }) => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
};
function find(
  node: ReactNode,
  predicate: (element: ReactElement<Props>) => boolean,
): ReactElement<Props> | undefined {
  if (Array.isArray(node))
    return (node as ReactNode[]).map((child) => find(child, predicate)).find(Boolean);
  if (!isValidElement<Props>(node)) return;
  if (predicate(node)) return node;
  return find(node.props.children, predicate);
}
function fixture() {
  let active = viewer,
    open = true,
    cursor = 0;
  const slots: unknown[] = [],
    effects: (() => void)[] = [];
  type Effect = { deps: unknown[]; cleanup?: () => void };
  const track = vi.fn(),
    action = vi.fn<typeof import('./post-actions').sharePost>();
  const profile = vi
    .fn<typeof import('./post-actions').readOwnReshareProfile>()
    .mockImplementation((id) => Promise.resolve({ viewerId: id, handle: 'fixture.reader' }));
  function effect(run: () => void | (() => void), deps: unknown[]) {
    const index = cursor++,
      prior = slots[index] as Effect | undefined;
    if (
      deps.length === prior?.deps.length &&
      deps.every((value, i) => Object.is(value, prior.deps[i]))
    )
      return;
    effects.push(() => {
      prior?.cleanup?.();
      const cleanup = run();
      slots[index] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
    });
  }
  const dependencies: Record<string, unknown> = {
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
          (value: unknown) => {
            slots[i] =
              typeof value === 'function' ? (value as (old: unknown) => unknown)(slots[i]) : value;
          },
        ];
      },
      useEffect: effect,
      useLayoutEffect: effect,
      useTransition: () => [false, (run: () => Promise<void>) => void run()],
    },
    '@/i18n/client': {
      useT: () => (key: string, values?: Record<string, unknown>) =>
        values ? key + ' ' + JSON.stringify(values) : key,
    },
    '../_ui/Dialog': {
      Dialog: ({ open: visible, children }: { open: boolean; children: ReactNode }) =>
        visible ? jsx('section', { children }) : null,
    },
    './post-actions': {
      sharePost: action,
      readOwnReshareProfile: profile,
      shareTargets: vi.fn(),
      sendPostToConversation: vi.fn(),
      checkPostToConversation: vi.fn(),
      retryPostToConversation: vi.fn(),
    },
    './reactions': { useReactionViewer: () => active },
    './post-reshare-receipt': receipts,
    '../_analytics/AnalyticsProvider': { useAnalytics: () => ({ track }) },
    '../(app)/messages/messaging-actions': { readKeyedMessageReplay: vi.fn() },
  };
  const out = {} as typeof import('./ShareDialog');
  (
    compileFunction(source, ['exports', 'require']) as (
      out: typeof import('./ShareDialog'),
      req: (name: string) => unknown,
    ) => void
  )(out, (name) => {
    if (!(name in dependencies)) throw Error('Unexpected share fixture dependency');
    return dependencies[name];
  });
  function render() {
    cursor = 0;
    const tree = out.ShareDialog({
      post,
      open,
      onClose: () => {
        open = false;
      },
      url: 'https://fixture.invalid/p/' + postId,
    });
    effects.splice(0).forEach((run) => run());
    return tree;
  }
  return {
    render,
    action,
    profile,
    track,
    actor: (id: string) => {
      active = id;
    },
    visible: (value: boolean) => {
      open = value;
    },
    html: () => renderToStaticMarkup(render()),
    button: (key: string) =>
      find(render(), (el) => el.type === 'button' && el.props.children === key)?.props,
    input: () => find(render(), (el) => el.type === 'textarea')?.props,
    select: (value: string) =>
      find(render(), (el) => el.type === 'select')?.props.onChange?.({ target: { value } }),
    submit: () => find(render(), (el) => el.type === 'form')?.props.onSubmit,
  };
}
async function settle() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}
it('uncertain quote freezes exact draft and audience across close/reopen, no duplicate write; independent sharing remains', async () => {
  const f = fixture();
  expect(f.button('post.repost')?.disabled).toBe(true);
  await settle();
  expect(f.button('post.repost')?.disabled).toBe(false);
  f.select('PUBLIC');
  f.button('post.quote')?.onClick?.();
  const raw = '  My exact quote\n\n\nline  ';
  f.input()?.onChange?.({ target: { value: raw } });
  let complete: (value: Awaited<ReturnType<typeof f.action>>) => void = () => {};
  f.action.mockReturnValueOnce(
    new Promise((done) => {
      complete = done;
    }),
  );
  const submit = f.submit();
  submit?.({ preventDefault: () => {} });
  submit?.({ preventDefault: () => {} });
  expect(f.action).toHaveBeenCalledExactlyOnceWith(
    postId,
    { audience: 'PUBLIC', originalId: postId, body: 'My exact quote\n\nline' },
    viewer,
  );
  expect(f.input()?.readOnly).toBe(true);
  complete({ ok: false, code: 'RESHARE_UNCONFIRMED' });
  await settle();
  expect(f.html()).toContain('post.reshareUnconfirmed');
  expect(f.html()).toContain('href="/u/fixture.reader"');
  expect(f.input()?.value).toBe(raw);
  f.visible(false);
  void f.render();
  f.visible(true);
  void f.render();
  await settle();
  expect(f.input()?.value).toBe(raw);
  expect(f.input()?.readOnly).toBe(true);
  f.submit()?.({ preventDefault: () => {} });
  expect(f.action).toHaveBeenCalledTimes(1);
  f.button('common.back')?.onClick?.();
  expect(f.button('post.repost')?.disabled).toBe(true);
  expect(f.button('post.copyLink')).toBeDefined();
  expect(f.button('post.sendInMessage')).toBeDefined();
  expect(f.track).not.toHaveBeenCalled();
});
it('existing exact plain repost status shows actual stored audience and archived state but never creation analytics', async () => {
  const f = fixture();
  void f.render();
  await settle();
  f.select('PRIVATE');
  f.action.mockResolvedValueOnce({
    ok: true,
    share: {
      postId: created,
      originalId: postId,
      kind: 'REPOST',
      audience: 'PUBLIC',
      archived: true,
    },
  });
  f.button('post.repost')?.onClick?.();
  await settle();
  const html = f.html();
  expect(html).toContain('post.reshareArchived');
  expect(html).toContain('composer.audiences.PUBLIC');
  expect(html).toContain('href="/p/' + created + '"');
  expect(f.track).not.toHaveBeenCalled();
});
it('only exact current confirmed quote tracks new creation; retired actor ignores late receipt', async () => {
  const f = fixture();
  void f.render();
  await settle();
  f.button('post.quote')?.onClick?.();
  f.input()?.onChange?.({ target: { value: 'Exact text' } });
  f.action.mockResolvedValueOnce({
    ok: true,
    share: {
      postId: created,
      originalId: postId,
      kind: 'QUOTE',
      audience: 'FOLLOWERS',
      archived: false,
    },
  });
  f.submit()?.({ preventDefault: () => {} });
  await settle();
  expect(f.html()).toContain('post.quoted');
  expect(f.track).toHaveBeenCalledExactlyOnceWith('share_created', { postId, channel: 'quote' });
  const next = fixture();
  void next.render();
  await settle();
  next.button('post.quote')?.onClick?.();
  next.input()?.onChange?.({ target: { value: 'Old owner text' } });
  let complete: (value: Awaited<ReturnType<typeof next.action>>) => void = () => {};
  next.action.mockReturnValueOnce(
    new Promise((done) => {
      complete = done;
    }),
  );
  next.submit()?.({ preventDefault: () => {} });
  next.actor(other);
  void next.render();
  complete({
    ok: true,
    share: {
      postId: created,
      originalId: postId,
      kind: 'QUOTE',
      audience: 'FOLLOWERS',
      archived: false,
    },
  });
  await settle();
  expect(next.track).not.toHaveBeenCalled();
  expect(next.html()).not.toContain('post.quoted');
});

it('optional telemetry failure cannot replace exact confirmed quote with ambiguous outcome', async () => {
  const f = fixture();
  void f.render();
  await settle();
  f.button('post.quote')?.onClick?.();
  f.input()?.onChange?.({ target: { value: 'Confirmed quote' } });
  f.action.mockResolvedValueOnce({
    ok: true,
    share: {
      postId: created,
      originalId: postId,
      kind: 'QUOTE',
      audience: 'FOLLOWERS',
      archived: false,
    },
  });
  f.track.mockImplementationOnce(() => {
    throw Error('Telemetry unavailable');
  });
  f.submit()?.({ preventDefault: () => {} });
  await settle();
  expect(f.html()).toContain('post.quoted');
  expect(f.html()).not.toContain('post.reshareUnconfirmed');
});
