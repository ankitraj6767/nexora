import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it } from 'vitest';
import type { MediaView } from '@/lib/types';
import type { LightboxImage } from '../_ui/Lightbox';

type Component = typeof import('./PostMedia').PostMedia;
type Props = {
  children?: ReactNode;
  media?: MediaView;
  images?: LightboxImage[];
  index?: number | null;
  onOpen?: () => void;
  onClick?: () => void;
  type?: string;
  'aria-label'?: string;
  onIndex?: (index: number) => void;
  onClose?: () => void;
};
const Viewer = () => null;
const earlier = photo('earlier');
const middle = photo('chosen');
const later = photo('later');

function photo(id: string, status = 'READY', fixtureVersion = 'first'): MediaView {
  return {
    id,
    kind: 'IMAGE',
    status,
    altText: `Caption for ${id}`,
    renditions:
      status === 'READY'
        ? [
            {
              variant: 'LARGE',
              url: `/fixture/${id}/${fixtureVersion}`,
              expiresAt: '2060-01-01T00:00:00Z',
              width: 1000,
              height: 600,
              byteSize: 50,
            },
          ]
        : [],
  };
}

const output = ts.transpileModule(
  readFileSync(new URL('./PostMedia.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'PostMedia.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;

function nodes(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(nodes)];
}

function mount() {
  const slots: unknown[] = [];
  let cursor = 0;
  let dirty = false;
  const dependencies: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const i = cursor++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (next: unknown) => {
            if (!Object.is(next, slots[i])) {
              slots[i] = next;
              dirty = true;
            }
          },
        ];
      },
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/i18n/client': { useT: () => (key: string) => key },
    '../_ui/Lightbox': { Lightbox: Viewer },
    './VideoPlayer': { VideoPlayer: () => null },
    '../_data-saver/DataSaverProvider': { useDataSaver: () => false },
  };
  const exports = {} as { PostMedia: Component };
  const load = compileFunction(output, ['exports', 'require']) as (
    exports: { PostMedia: Component },
    find: (name: string) => unknown,
  ) => void;
  load(exports, (name) => {
    if (!(name in dependencies)) throw Error(`Unexpected PostMedia dependency: ${name}`);
    return dependencies[name];
  });

  function render(media?: MediaView[], all = false) {
    for (let pass = 0; pass < 4; pass++) {
      cursor = 0;
      dirty = false;
      const tree = exports.PostMedia({ media, all });
      if (!dirty) return nodes(tree);
    }
    throw new Error('PostMedia did not settle its own selection');
  }
  function view(media?: MediaView[]) {
    return render(media).find((item) => item.type === Viewer)?.props;
  }

  return {
    view,
    overflow: (media: MediaView[], all = false) =>
      render(media, all).find((item) => item.type === 'button')?.props,
    open: (media: MediaView[], id: string) => {
      const tile = render(media).find((item) => item.props.media?.id === id);
      const onOpen = tile?.props.onOpen;
      if (!onOpen) throw Error('Expected ready photo opener');
      onOpen();
    },
    eligible: (media: MediaView[], id: string) =>
      typeof render(media).find((item) => item.props.media?.id === id)?.props.onOpen === 'function',
    selected: (media?: MediaView[]) => {
      const current = view(media);
      return typeof current?.index === 'number' ? current.images?.[current.index] : undefined;
    },
  };
}

it('keeps the selected photo and takes only its current source when earlier media becomes ready', () => {
  const component = mount();
  const before = [photo('earlier', 'PROCESSING'), middle, later];
  const after = [earlier, photo('chosen', 'READY', 'newly-read'), later];
  expect(component.eligible(before, earlier.id)).toBe(false);
  component.open(before, middle.id);
  expect(component.selected(before)?.alt).toBe(middle.altText);
  expect(component.selected(after)).toMatchObject({
    alt: middle.altText,
    src: '/fixture/chosen/newly-read',
  });
  expect(component.view(after)?.index).toBe(1);
});

it('closes a lost selection without switching to its replacement or reopening when eligible again', () => {
  const component = mount();
  const initial = [earlier, middle, later];
  component.open(initial, middle.id);
  const lost = [earlier, photo('chosen', 'REJECTED'), later];
  expect(component.view(lost)?.index).toBeNull();
  expect(component.selected(lost)).toBeUndefined();
  expect(component.view(lost)?.images?.map((image) => image.alt)).toEqual([
    earlier.altText,
    later.altText,
  ]);
  expect(component.view(initial)?.index).toBeNull();
  component.open(initial, middle.id);
  expect(component.view(undefined)).toBeUndefined();
  expect(component.view(initial)?.index).toBeNull();
});

it('keeps next and previous selection using the latest eligible order after the album reorders', () => {
  const component = mount();
  const initial = [earlier, middle, later];
  component.open(initial, middle.id);
  const after = [middle, later, earlier];
  expect(component.view(after)?.index).toBe(0);
  expect(component.selected(after)?.alt).toBe(middle.altText);
  component.view(after)?.onIndex?.(1);
  expect(component.selected(after)?.alt).toBe(later.altText);
  component.view(after)?.onIndex?.(0);
  expect(component.selected(after)?.alt).toBe(middle.altText);
  component.view(after)?.onClose?.();
  expect(component.view(after)?.index).toBeNull();
});

it('keeps ordinary navigation and explicit close on an unchanged ready album', () => {
  const component = mount();
  const initial = [earlier, middle, later];
  component.open(initial, earlier.id);
  component.view(initial)?.onIndex?.(2);
  expect(component.selected(initial)?.alt).toBe(later.altText);
  component.view(initial)?.onClose?.();
  expect(component.view(initial)?.index).toBeNull();
});

it('offers a labelled overflow opener to the first eligible hidden photo when tile four has no opener', () => {
  const component = mount();
  const unavailable = [
    photo('one', 'PROCESSING'),
    photo('two', 'FAILED'),
    photo('three', 'REJECTED'),
    photo('four', 'FAILED'),
  ];
  const video = { ...photo('hidden-video'), kind: 'VIDEO' };
  const hidden = photo('hidden-ready');
  const album = [...unavailable, video, photo('hidden-processing', 'PROCESSING'), hidden];
  expect(component.eligible(album, 'four')).toBe(false);
  const overflow = component.overflow(album);
  expect(overflow).toMatchObject({ type: 'button', 'aria-label': 'post.openImage' });
  overflow?.onClick?.();
  expect(component.selected(album)?.alt).toBe(hidden.altText);
  expect(component.view(album)?.index).toBe(0);
  expect(component.overflow(album, true)).toBeUndefined();
});

it('does not promise an overflow opener if no hidden photo is eligible', () => {
  const component = mount();
  const album = [
    earlier,
    middle,
    later,
    photo('four', 'FAILED'),
    photo('hidden', 'PROCESSING'),
    { ...photo('hidden-video'), kind: 'VIDEO' },
  ];
  expect(component.overflow(album)).toBeUndefined();
  expect(component.eligible(album, 'four')).toBe(false);
});

it('does not replace the existing tile-four opener when that photo is ready', () => {
  const component = mount();
  const cover = photo('cover');
  const hidden = photo('hidden-ready');
  const album = [earlier, middle, later, cover, hidden];
  expect(component.overflow(album)).toBeUndefined();
  component.open(album, cover.id);
  expect(component.selected(album)?.alt).toBe(cover.altText);
  component.view(album)?.onIndex?.(4);
  expect(component.selected(album)?.alt).toBe(hidden.altText);
});
