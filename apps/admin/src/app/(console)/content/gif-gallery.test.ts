import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as formats from '@/lib/format';
import * as receipt from './gif-original';
import * as renditions from './media-renditions';
import type { ContentSnapshot, MediaView } from '@/lib/types';

type Props = {
  children?: ReactNode;
  src?: string;
  referrerPolicy?: string;
  role?: string;
  revealed?: boolean;
  onClick?: (event?: { preventDefault: () => void }) => void;
  href?: string;
  onError?: () => void;
  className?: string;
};
const original = {
  variant: 'ORIGINAL',
  url: 'https://media.example.test/original.gif?sig=fixture',
  contentType: 'image/gif',
  expiresAt: '2099-01-01T00:00:00Z',
};
const item: MediaView = {
  id: '00000000-0000-4000-8000-000000000001',
  kind: 'GIF',
  status: 'READY',
  contentType: 'image/gif',
  renditions: [
    {
      ...original,
      variant: 'LARGE',
      url: 'https://media.example.test/flattened.png',
      contentType: 'image/png',
    },
    original,
  ],
};
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture() {
  const hooks: unknown[] = [];
  let at = 0;
  const source = ts.transpileModule(
    readFileSync(new URL('./SnapshotView.tsx', import.meta.url), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': { default: 'fixture-link' },
    '@/lib/format': formats,
    './gif-original': receipt,
    './media-renditions': renditions,
    react: {
      useState: (value: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = value;
        return [
          hooks[i],
          (next: unknown) => {
            hooks[i] =
              typeof next === 'function'
                ? (next as (previous: unknown) => unknown)(hooks[i])
                : next;
          },
        ];
      },
    },
  };
  const out = {} as typeof import('./SnapshotView');
  (
    compileFunction(source, ['exports', 'require']) as (
      out: object,
      dep: (name: string) => unknown,
    ) => void
  )(out, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return {
    out,
    gif: (revealed: boolean, media = item) => {
      at = 0;
      return elements(out.GifMedia({ item: media, revealed, description: 'Synthetic GIF' }));
    },
    nonGif: (revealed: boolean, media: MediaView) => {
      at = 0;
      return elements(out.NonGifMedia({ item: media, revealed, description: 'Synthetic media' }));
    },
    gallery: () => {
      at = 0;
      return elements(out.MediaGallery({ media: [item] }));
    },
    snapshot: (value: ContentSnapshot) => {
      at = 0;
      return elements(out.SnapshotView({ snapshot: value, headingPrefix: 'fixture' }));
    },
  };
}
it('audited gallery reveal toggles only after deliberate action and hidden GIF has no image request', () => {
  const view = fixture();
  expect(view.gallery().find((n) => n.type === view.out.GifMedia)?.props.revealed).toBe(false);
  view
    .gallery()
    .find((n) => n.type === 'button')
    ?.props.onClick?.();
  expect(view.gallery().find((n) => n.type === view.out.GifMedia)?.props.revealed).toBe(true);
  view
    .gallery()
    .find((n) => n.type === 'button')
    ?.props.onClick?.();
  expect(view.gallery().find((n) => n.type === view.out.GifMedia)?.props.revealed).toBe(false);
  const gif = fixture();
  expect(gif.gif(false).some((n) => n.type === 'img')).toBe(false);
  const image = gif.gif(true).find((n) => n.type === 'img');
  expect(image?.props.src).toBe(original.url);
  expect(image?.props.referrerPolicy).toBe('no-referrer');
  expect(gif.gif(false).some((n) => n.type === 'img')).toBe(false);
});
it('expired/flattened/error unavailable never substitutes still or retries a native read', () => {
  const view = fixture();
  expect(
    view
      .gif(true, { ...item, renditions: [{ ...original, expiresAt: '2000-01-01T00:00:00Z' }] })
      .some((n) => n.type === 'img'),
  ).toBe(false);
  expect(
    view
      .gif(true, { ...item, renditions: [item.renditions[0]!] })
      .some((n) => n.props.role === 'alert'),
  ).toBe(true);
  view
    .gif(true)
    .find((n) => n.type === 'img')
    ?.props.onError?.();
  expect(view.gif(true).some((n) => n.type === 'img')).toBe(false);
  expect(view.gif(true).some((n) => n.props.role === 'alert')).toBe(true);
});
it('native media-withheld snapshot never mounts gallery despite a supplied media list', () => {
  const view = fixture();
  const snapshot: ContentSnapshot = {
    targetType: 'COMMENT',
    targetId: item.id,
    readAt: '2026-12-26T12:00:00Z',
    content: {},
    media: [item],
    mediaWithheld: true,
    labels: [],
    openCases: [],
  };
  expect(view.snapshot(snapshot).some((n) => n.type === view.out.MediaGallery)).toBe(false);
});

const image: MediaView = {
  ...item,
  kind: 'IMAGE',
  contentType: 'image/jpeg',
  renditions: [
    {
      ...original,
      variant: 'LARGE',
      contentType: 'image/jpeg',
      url: 'https://media.example.test/image.jpg?sig=fixture',
    },
  ],
};
const video: MediaView = {
  ...image,
  kind: 'VIDEO',
  contentType: 'video/mp4',
  renditions: [
    { ...image.renditions[0]!, variant: 'POSTER' },
    {
      ...original,
      variant: 'HLS',
      contentType: 'application/vnd.apple.mpegurl',
      url: 'https://media.example.test/master.m3u8?sig=fixture',
    },
  ],
};
it('existing image blur/reveal is preserved and native load failure is explicit', () => {
  const view = fixture();
  const blurred = view.nonGif(false, image).find((n) => n.type === 'img');
  expect(blurred?.props.className).toContain('blur-xl');
  expect(blurred?.props.referrerPolicy).toBe('no-referrer');
  const revealed = view.nonGif(true, image).find((n) => n.type === 'img');
  expect(revealed?.props.className).not.toContain('blur-xl');
  revealed?.props.onError?.();
  expect(view.nonGif(true, image).some((n) => n.type === 'img')).toBe(false);
  expect(view.nonGif(true, image).some((n) => n.props.role === 'alert')).toBe(true);
});
it('video native stream only after reveal, a link expiring before click is refused with read-only recovery', () => {
  const view = fixture();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2098-12-31T23:59:00Z'));
  try {
    expect(view.nonGif(false, video).some((n) => n.type === 'a')).toBe(false);
    const link = view.nonGif(true, video).find((n) => n.type === 'a');
    expect(link?.props.href).toBe(video.renditions[1]?.url);
    clock.mockReturnValue(Date.parse('2099-01-01T00:01:00Z'));
    const prevented = vi.fn();
    link?.props.onClick?.({ preventDefault: prevented });
    expect(prevented).toHaveBeenCalledTimes(1);
    expect(view.nonGif(true, video).some((n) => n.type === 'a')).toBe(false);
    expect(view.nonGif(true, video).some((n) => n.props.role === 'alert')).toBe(true);
  } finally {
    clock.mockRestore();
  }
});
it('malformed media or newly withheld permission cannot mount previous links/images', () => {
  const view = fixture();
  const snapshot: ContentSnapshot = {
    targetType: 'POST',
    targetId: item.id,
    readAt: '2026-12-26T12:00:00Z',
    content: {},
    media: [image, video],
    mediaWithheld: false,
    labels: [],
    openCases: [],
  };
  expect(view.snapshot(snapshot).some((n) => n.type === view.out.MediaGallery)).toBe(true);
  const previous = view.snapshot(snapshot).find((n) => n.type === view.out.MediaGallery)?.key;
  const next = view
    .snapshot({ ...snapshot, readAt: '2026-12-26T12:01:00Z' })
    .find((n) => n.type === view.out.MediaGallery)?.key;
  expect(previous).toBeTruthy();
  expect(next).not.toBe(previous);

  expect(
    view
      .snapshot({ ...snapshot, mediaWithheld: true })
      .some((n) => n.type === view.out.MediaGallery),
  ).toBe(false);
  expect(
    view
      .snapshot({ ...snapshot, mediaWithheld: undefined })
      .some((n) => n.type === view.out.MediaGallery),
  ).toBe(false);
  expect(
    view.snapshot({ ...snapshot, media: undefined }).some((n) => n.type === view.out.MediaGallery),
  ).toBe(false);
  expect(view.nonGif(true, { ...image, kind: 'DOCUMENT' }).some((n) => n.type === 'img')).toBe(
    false,
  );
  expect(
    view
      .nonGif(true, {
        ...video,
        renditions: [{ ...video.renditions[1]!, contentType: 'text/html' }],
      })
      .some((n) => n.type === 'a'),
  ).toBe(false);
});
