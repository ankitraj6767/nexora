import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it } from 'vitest';
import * as formats from '@/lib/format';
import * as receipt from './gif-original';
import type { ContentSnapshot, MediaView } from '@/lib/types';

type Props = {
  children?: ReactNode;
  src?: string;
  referrerPolicy?: string;
  role?: string;
  revealed?: boolean;
  onClick?: () => void;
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
