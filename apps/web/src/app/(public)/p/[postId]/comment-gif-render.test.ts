import { createElement, useEffect, useRef, useState } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it } from 'vitest';

import { exactCommentGif } from '@/lib/comment-receipt';
import type { MediaView } from '@/lib/types';
import type { useCommentSubmission } from './useCommentSubmission';

const production = ts.transpileModule(
  readFileSync(new URL('./CommentGif.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const actualDependencies: Record<string, unknown> = {
  react: { useEffect, useRef, useState },
  'react/jsx-runtime': jsxRuntime,
  '@/i18n/client': { useT: () => (key: string) => key },
  '@/lib/comment-receipt': { exactCommentGif },
  '@/app/(app)/composer/GifPicker': { GifPicker: () => null },
};
const actual = {} as typeof import('./CommentGif');
const loadActual = compileFunction(production, ['exports', 'require']) as (
  out: typeof actual,
  require: (key: string) => unknown,
) => void;
loadActual(actual, (key: string) => {
  if (!(key in actualDependencies)) throw Error('Unexpected GIF render dependency ' + key);
  return actualDependencies[key];
});
const { CommentGif, CommentGifAttachment } = actual;
const id = '33333333-3333-4333-8333-333333333333';
const thumbUrl = 'https://media.example.invalid/static-thumb';
const gifUrl = 'https://media.example.invalid/authorized-original';
const media: MediaView = {
  id,
  kind: 'GIF',
  status: 'READY',
  renditions: [
    {
      variant: 'THUMB',
      contentType: 'image/png',
      url: thumbUrl,
      expiresAt: '2027-01-01T00:00:00Z',
      width: 32,
      height: 32,
      byteSize: 12,
    },
    {
      variant: 'ORIGINAL',
      contentType: 'image/gif',
      url: gifUrl,
      expiresAt: '2027-01-01T00:00:00Z',
      width: 64,
      height: 64,
      byteSize: 20,
    },
  ],
};
it('authorized existing GIF read starts with static thumb, never animation or provider URL, regardless of write flag', () => {
  const markup = renderToStaticMarkup(createElement(CommentGif, { media }));
  expect(markup).toContain(thumbUrl);
  expect(markup).not.toContain(gifUrl);
  expect(markup).toContain('comments.gifPlay');
  expect(markup).toContain('no-referrer');
});
it('withheld, flattened, processing or malformed attachment never renders a media URL', () => {
  for (const props of [
    { media, unavailable: true as const },
    { media: { ...media, status: 'PROCESSING' } },
    { media: { ...media, renditions: media.renditions?.slice(0, 1) } },
    { media: { ...media, renditions: [null] as unknown as MediaView['renditions'] } },
  ]) {
    const markup = renderToStaticMarkup(createElement(CommentGif, props));
    expect(markup).not.toContain('media.example.invalid');
    expect(markup).not.toContain(id);
    expect(markup).toContain('comments.gifUnavailable');
  }
});
it('default off exposes no write picker; explicit capability exposes it without hiding existing GIF reads', () => {
  const submission = { ownerMatches: true, frozen: false } as ReturnType<
    typeof useCommentSubmission
  >;
  const props = { postId: id, viewerId: id, submission };
  expect(renderToStaticMarkup(createElement(CommentGifAttachment, props))).toBe('');
  expect(
    renderToStaticMarkup(
      createElement(CommentGifAttachment, {
        ...props,
        capabilities: { searchEnabled: false, provider: null },
      }),
    ),
  ).toContain('comments.gifAdd');
});
it('manual play switches only to the same exact authorized original; pause restores static thumbnail', () => {
  type Node = { type: string; props: Record<string, unknown> };
  const slots: unknown[] = [];
  let pos = 0;
  const jsx = (type: string, pr: Record<string, unknown>) => ({ type, props: pr });
  const source = ts.transpileModule(
    readFileSync(new URL('./CommentGif.tsx', import.meta.url), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  const deps: Record<string, unknown> = {
    react: {
      useRef: (initial: unknown) => ({ current: initial }),
      useState: (initial: unknown) => {
        const i = pos++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (value: unknown) => {
            slots[i] = value;
          },
        ];
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    '@/i18n/client': { useT: () => (key: string) => key },
    '@/lib/comment-receipt': { exactCommentGif },
    '@/app/(app)/composer/GifPicker': { GifPicker: () => null },
  };
  const loaded = {} as { CommentGif: (props: { media: MediaView }) => Node };
  const load = compileFunction(source, ['exports', 'require']) as (
    out: typeof loaded,
    require: (key: string) => unknown,
  ) => void;
  load(loaded, (key: string) => {
    if (!(key in deps)) throw Error('Unexpected GIF render dependency ' + key);
    return deps[key];
  });
  const render = () => {
    pos = 0;
    return loaded.CommentGif({ media }).props.children as Node[];
  };
  let [img, button] = render();
  expect(img?.props.src).toBe(thumbUrl);
  (button?.props.onClick as () => void)();
  [img, button] = render();
  expect(img?.props.src).toBe(gifUrl);
  expect(button?.props['aria-pressed']).toBe(true);
  (button?.props.onClick as () => void)();
  [img] = render();
  expect(img?.props.src).toBe(thumbUrl);
});
