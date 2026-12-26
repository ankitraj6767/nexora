import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it } from 'vitest';
import * as media from '@/lib/media';
import type { PostMediaRead } from '@/lib/post-media-preview';
type Component = typeof import('./PostMediaPreview').PostMediaPreview;
const source = ts.transpileModule(
  readFileSync(new URL('./PostMediaPreview.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'PostMediaPreview.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  out: { PostMediaPreview: Component },
  require: (name: string) => unknown,
) => void;
function render(value: PostMediaRead) {
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/media': media,
  };
  const out = {} as { PostMediaPreview: Component };
  load(out, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  return renderToStaticMarkup(out.PostMediaPreview({ media: value }));
}
const id = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const url = 'https://synthetic.example/photo?signature=fixture';
it('image/poster lazy no referrer, actual description escaped and no complete-review claim', () => {
  const html = render({
    status: 'ready',
    items: [
      { id, kind: 'IMAGE', status: 'READY', altText: 'Synthetic <photo>', previewUrl: url },
      { id: other, kind: 'VIDEO', status: 'READY', previewUrl: url },
    ],
  });
  expect(html).toContain('Attached media');
  expect(html).toContain('Synthetic &lt;photo&gt;');
  expect(html).toContain('loading="lazy"');
  expect(html).toContain('no-referrer');
  expect(html).toContain('Poster image only; video playback is not shown here.');
  expect(html).toContain('This is not a complete review');
  expect(html).not.toContain('<video');
});
it('unknown, real empty, processing and unsupported explicitly distinct; no hidden fake media', () => {
  expect(render({ status: 'unavailable' })).toContain('Attached media could not be confirmed');
  expect(render({ status: 'ready', items: [] })).toBe('');
  const html = render({
    status: 'ready',
    items: [
      { id, kind: 'AUDIO', status: 'READY' },
      { id: other, kind: 'IMAGE', status: 'PROCESSING' },
    ],
  });
  expect(html).toContain('Preview is not supported in Studio.');
  expect(html).toContain('This media is not ready for preview.');
  expect(html).not.toContain('<img');
});
