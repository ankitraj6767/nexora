import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import * as gifs from '@/lib/comment-gif-preview';
import type { ModerationState } from './actions';

type Props = {
  children?: ReactNode;
  label?: string;
  onClick?: () => void;
  onReady?: (url: string | null) => void;
  onLoad?: () => void;
  onError?: () => void;
  src?: string;
  referrerPolicy?: string;
  action?: (previous: ModerationState, data: FormData) => Promise<ModerationState>;
};
const id = '00000000-0000-4000-8000-000000000001';
const post = '00000000-0000-4000-8000-000000000002';
const author = '00000000-0000-4000-8000-000000000003';
const gif: gifs.CommentGifPreview = {
  status: 'available',
  url: 'https://media.example.test/original.gif?s=synthetic',
  expiresAt: '2099-01-01T00:00:00Z',
};
const approve = vi.fn(),
  remove = vi.fn(),
  restrict = vi.fn(),
  ready = vi.fn(),
  reload = vi.fn();
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture(
  name: 'review' | 'preview',
  initial: gifs.CommentGifPreview | null | undefined = gif,
  bodyPresent = false,
) {
  let at = 0;
  const hooks: unknown[] = [];
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/comment-gif-preview': gifs,
    '@/components/CommentGifPreview': { CommentGifPreview: 'fixture-gif' },
    './ModerationButton': { ModerationButton: 'fixture-action', ModerationGroup: 'fixture-group' },
    './actions': { approveComment: approve, deleteComment: remove, restrictAccount: restrict },
    react: {
      useState: (v: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = v;
        return [
          hooks[i],
          (next: unknown) => {
            hooks[i] = next;
          },
        ];
      },
    },
  };
  const path =
    name === 'review' ? './HeldCommentReview.tsx' : '../../../components/CommentGifPreview.tsx';
  const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const out = {} as {
    HeldCommentReview: (props: {
      commentId: string;
      postId: string;
      authorId: string;
      bodyPresent: boolean;
      gif?: gifs.CommentGifPreview;
    }) => ReactNode;
    CommentGifPreview: (props: {
      gif: gifs.CommentGifPreview;
      onReady: (url: string | null) => void;
    }) => ReactNode;
  };
  (
    compileFunction(source, ['exports', 'require', 'window']) as (
      out: object,
      dep: (name: string) => unknown,
      window: object,
    ) => void
  )(
    out,
    (n) => {
      if (!(n in deps)) throw Error(n);
      return deps[n];
    },
    { location: { reload } },
  );
  return () => {
    at = 0;
    return elements(
      name === 'review'
        ? out.HeldCommentReview({
            commentId: id,
            postId: post,
            authorId: author,
            bodyPresent,
            gif: initial ?? undefined,
          })
        : out.CommentGifPreview({ gif: initial ?? { status: 'unavailable' }, onReady: ready }),
    );
  };
}
beforeEach(() => vi.resetAllMocks());
it('GIF-only cannot be approved before actual exact original loaded, unrelated callback cannot unlock', async () => {
  const render = fixture('review');
  const button = () => render().find((n) => n.props.label === 'Approve');
  expect(button()).toBeUndefined();
  expect(render().some((n) => n.props.label === 'Delete')).toBe(true);
  render()
    .find((n) => n.type === 'fixture-gif')
    ?.props.onReady?.('https://other.example.test/gif');
  expect(button()).toBeUndefined();
  render()
    .find((n) => n.type === 'fixture-gif')
    ?.props.onReady?.(gif.url);
  approve.mockResolvedValueOnce({ done: 'Approved' });
  await button()?.props.action?.({}, new FormData());
  expect(approve).toHaveBeenCalledTimes(1);
  render()
    .find((n) => n.type === 'fixture-gif')
    ?.props.onReady?.(null);
  expect(button()).toBeUndefined();
});
it('unavailable attachment never approves even with its text, and legacy blank is explicitly unreviewable', () => {
  expect(
    fixture('review', { status: 'unavailable' }, true)().some((n) => n.props.label === 'Approve'),
  ).toBe(false);
  expect(fixture('review', null, false)().some((n) => n.props.label === 'Approve')).toBe(false);
  expect(
    fixture('review', null, true)().find((n) => n.props.label === 'Approve')?.props.action,
  ).toBe(approve);
});
it('a once-loaded preview that expired by submit never invokes approval', async () => {
  const render = fixture('review', { ...gif, expiresAt: '2000-01-01T00:00:00Z' });
  render()
    .find((n) => n.type === 'fixture-gif')
    ?.props.onReady?.(gif.url);
  const result = await render()
    .find((n) => n.props.label === 'Approve')
    ?.props.action?.({}, new FormData());
  expect(result?.error).toContain('no longer current');
  expect(approve).not.toHaveBeenCalled();
});
it('explicit animation reveal only then native element; error revokes reviewable receipt', () => {
  const render = fixture('preview');
  expect(render().some((n) => n.type === 'img')).toBe(false);
  render()
    .find((n) => n.props.children === 'Show GIF animation')
    ?.props.onClick?.();
  const img = render().find((n) => n.type === 'img');
  expect(img?.props.src).toBe(gif.url);
  expect(img?.props.referrerPolicy).toBe('no-referrer');
  img?.props.onLoad?.();
  expect(ready).toHaveBeenLastCalledWith(gif.url);
  img?.props.onError?.();
  expect(ready).toHaveBeenLastCalledWith(null);
  expect(render().some((n) => n.type === 'img')).toBe(false);
});
