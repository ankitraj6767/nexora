import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, useState, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { checkedCaptionTracks } from './caption-inventory';
import { kindLabel, statusOf, thumbnailOf, formatBytes } from '@/lib/media';
import { shortDate } from '@/lib/format';

const ownerId = '00000000-0000-4000-8000-000000000001';
const assetId = '00000000-0000-4000-8000-000000000002';
const captionAssetId = '00000000-0000-4000-8000-000000000003';
const now = Date.parse('2026-12-26T00:00:00Z');
const track = {
  language: 'en-US',
  label: 'English (CC)',
  captionAssetId,
  url: 'https://fixture.example/track?sig=synthetic',
  expiresAt: '2026-12-26T00:05:00Z',
  createdAt: '2026-12-26T00:00:00.123456Z',
};

it('summarizes only metadata, with native null and expired paired receipts not available', () => {
  expect(checkedCaptionTracks([track], now)).toEqual([
    { language: 'en-US', label: 'English (CC)', available: true },
  ]);
  expect(checkedCaptionTracks([{ ...track, expiresAt: '2026-12-26T00:00:00Z' }], now)).toEqual([
    { language: 'en-US', label: 'English (CC)', available: false },
  ]);
  expect(checkedCaptionTracks([{ ...track, url: null, expiresAt: null }], now)).toEqual([
    { language: 'en-US', label: 'English (CC)', available: false },
  ]);
  expect(checkedCaptionTracks([{ ...track, url: undefined, expiresAt: undefined }], now)).toEqual([
    { language: 'en-US', label: 'English (CC)', available: false },
  ]);
  expect(checkedCaptionTracks([], now)).toEqual([]);
});

it.each([
  undefined,
  { items: [] },
  [{ ...track, language: 'EN-us' }],
  [{ ...track, language: 'en-u-ca-buddhist' }],
  [{ ...track, language: 'en-x-private' }],
  [{ ...track, label: '' }],
  [{ ...track, label: 'a'.repeat(81) }],
  [{ ...track, label: 'bad"label' }],
  [{ ...track, label: 'bad\nlabel' }],
  [{ ...track, captionAssetId: 'unknown' }],
  [{ ...track, createdAt: '2026-02-30T00:00:00Z' }],
  [{ ...track, url: null }],
  [{ ...track, expiresAt: null }],
  [{ ...track, url: 'javascript:fixture' }],
  [{ ...track, url: 'https://user@fixture.example/track' }],
  [track, { ...track, captionAssetId: assetId }],
  [track, { ...track, language: 'hi' }],
  Array.from({ length: 101 }, () => track),
])('malformed, over-bound or duplicate native receipt cannot masquerade as empty: %j', (raw) => {
  expect(checkedCaptionTracks(raw, now)).toBeNull();
});

it('native canonical script/region/variant tags and Unicode labels preserve declared text', () => {
  expect(
    checkedCaptionTracks(
      [
        { ...track, language: 'zh-Hant-TW', label: '繁體中文' },
        { ...track, language: 'de-DE-1996', label: 'Deutsch', captionAssetId: assetId },
      ],
      now,
    ),
  ).toEqual([
    { language: 'zh-Hant-TW', label: '繁體中文', available: true },
    { language: 'de-DE-1996', label: 'Deutsch', available: true },
  ]);
});

it('the actual MediaLibraryCard server render has an ordinary hard-navigation anchor only for video and retains existing controls', () => {
  type Card = typeof import('./MediaLibraryCard').MediaLibraryCard;
  const compiled = ts.transpileModule(
    readFileSync(new URL('./MediaLibraryCard.tsx', import.meta.url), 'utf8'),
    {
      fileName: 'MediaLibraryCard.tsx',
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  const load = compileFunction(compiled, ['exports', 'require']) as (
    out: { MediaLibraryCard: Card },
    dependency: (name: string) => unknown,
  ) => void;
  const deps: Record<string, unknown> = {
    react: { useState },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href, 'data-next-link': true }, children),
    },
    '@/lib/format': { shortDate },
    '@/lib/media': { kindLabel, statusOf, thumbnailOf, formatBytes },
    './MediaItemControls': {
      MediaItemControls: () => createElement('button', null, 'Existing controls'),
    },
  };
  const out = {} as { MediaLibraryCard: Card };
  load(out, (name) => {
    if (!(name in deps)) throw new Error(name);
    return deps[name];
  });
  const href = '/library?captions=' + assetId;
  const props = {
    ownerId,
    where: { label: 'Not used anywhere' },
    captionsHref: href,
    item: {
      createdAt: '2026-12-26T00:00:00Z',
      media: { id: assetId, status: 'READY', kind: 'VIDEO', renditions: [] },
    },
  };
  const html = renderToStaticMarkup(createElement(out.MediaLibraryCard, props));
  expect(html).toContain('<a href="' + href + '" class="nx-btn-secondary">View captions</a>');
  expect(html).not.toContain('data-next-link');
  expect(html).toContain('Existing controls');
  const image = renderToStaticMarkup(
    createElement(out.MediaLibraryCard, {
      ...props,
      item: { ...props.item, media: { ...props.item.media, kind: 'IMAGE' } },
    }),
  );
  expect(image).not.toContain('View captions');
  expect(image).toContain('Existing controls');
});
