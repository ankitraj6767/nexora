import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { exactCommentGif } from '@/lib/comment-receipt';

type Node = { type: unknown; props: Record<string, unknown> };
const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props });
function find(node: unknown, predicate: (n: Node) => boolean): Node | undefined {
  if (Array.isArray(node)) {
    for (const child of node as unknown[]) {
      const found = find(child, predicate);
      if (found) return found;
    }
  } else if (typeof node === 'object' && node !== null && 'type' in node && 'props' in node) {
    const n = node as Node;
    if (predicate(n)) return n;
    return find(n.props.children, predicate);
  }
}
function fixture<T>(
  file: string,
  deps: Record<string, unknown>,
  dynamicKey: string,
  getModule: () => unknown,
) {
  const source = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  let slot = 0,
    reads = 0;
  const slots: unknown[] = [],
    effects: (() => void)[] = [];
  const dependencies: Record<string, unknown> = {
    react: {
      useRef(initial: unknown) {
        const i = slot++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i];
      },
      useState(initial: unknown) {
        const i = slot++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (next: unknown) => {
            slots[i] =
              typeof next === 'function' ? (next as (prev: unknown) => unknown)(slots[i]) : next;
          },
        ];
      },
      useEffect(run: () => void | (() => void), keys: unknown[]) {
        const i = slot++;
        const prior = slots[i] as { keys: unknown[]; cleanup?: () => void } | undefined;
        if (!prior || keys.some((key, j) => !Object.is(key, prior.keys[j])))
          effects.push(() => {
            prior?.cleanup?.();
            const cleanup = run();
            slots[i] = { keys, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
          });
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    '@/i18n/client': { useT: () => (key: string) => key },
    ...deps,
  };
  const mod = {} as T;
  (
    compileFunction(source, ['exports', 'require']) as (
      out: T,
      req: (name: string) => unknown,
    ) => void
  )(mod, (name) => {
    if (name === dynamicKey) {
      reads++;
      return getModule();
    }
    if (!(name in dependencies)) throw Error('Unexpected lazy panel dependency');
    return dependencies[name];
  });
  return {
    mod,
    reads: () => reads,
    render(run: () => unknown) {
      slot = 0;
      const tree = run();
      effects.splice(0).forEach((effect) => effect());
      return tree;
    },
  };
}
async function settle() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}
const id = '33333333-3333-4333-8333-333333333333';
const GIF_KEY = '@/app/(app)/composer/GifPicker';
const Picker = () => null;
const Panel = () => null;
const button = (tree: unknown, key: string) =>
  find(tree, (n) => n.type === 'button' && n.props.children === key);
const click = (node: Node | undefined) => (node?.props.onClick as (() => void) | undefined)?.();
it('GIF picker is absent until mounted explicit Add, loads once, and retains the same mounted picker across close/reopen', async () => {
  const f = fixture<typeof import('./CommentGif')>(
    './CommentGif.tsx',
    { '@/lib/comment-receipt': { exactCommentGif } },
    GIF_KEY,
    () => ({ GifPicker: Picker }),
  );
  const submission = { ownerMatches: true, frozen: false } as Parameters<
    typeof f.mod.CommentGifAttachment
  >[0]['submission'];
  const props = {
    postId: id,
    viewerId: id,
    submission,
    capabilities: { searchEnabled: false, provider: null },
  };
  const render = () => f.render(() => f.mod.CommentGifAttachment(props));
  expect(button(render(), 'comments.gifAdd')?.props.disabled).toBe(true);
  const add = button(render(), 'comments.gifAdd');
  expect(add?.props.disabled).toBe(false);
  expect(f.reads()).toBe(0);
  click(add);
  click(add);
  expect(find(render(), (n) => n.props.children === 'gifPicker.loading')).toBeDefined();
  await settle();
  const opened = find(render(), (n) => n.type === Picker);
  expect(opened?.props.open).toBe(true);
  expect(f.reads()).toBe(1);
  (opened?.props.onClose as () => void)();
  expect(find(render(), (n) => n.type === Picker)?.props.open).toBe(false);
  click(button(render(), 'comments.gifAdd'));
  expect(find(render(), (n) => n.type === Picker)?.props.open).toBe(true);
  expect(f.reads()).toBe(1);
});
it('GIF module failure shows recoverable alert; retired owner never receives late dialog', async () => {
  let fail = true;
  const f = fixture<typeof import('./CommentGif')>(
    './CommentGif.tsx',
    { '@/lib/comment-receipt': { exactCommentGif } },
    GIF_KEY,
    () => {
      if (fail) throw Error('Synthetic unavailable');
      return { GifPicker: Picker };
    },
  );
  const submission = { ownerMatches: true, frozen: false } as Parameters<
    typeof f.mod.CommentGifAttachment
  >[0]['submission'];
  const props = {
    postId: id,
    viewerId: id,
    submission,
    capabilities: { searchEnabled: false, provider: null },
  };
  const render = () => f.render(() => f.mod.CommentGifAttachment(props));
  void render();
  click(button(render(), 'comments.gifAdd'));
  await settle();
  expect(find(render(), (n) => n.props.role === 'alert')?.props.children).toBe(
    'gifPicker.loadError',
  );
  expect(find(render(), (n) => n.type === Picker)).toBeUndefined();
  fail = false;
  click(button(render(), 'comments.gifAdd'));
  submission.ownerMatches = false;
  expect(render()).toBeNull();
  await settle();
  expect(render()).toBeNull();
  expect(f.reads()).toBe(2);
});
it('owner caption boundary exposes original heading and loading, explicit recovery, then original editor props', async () => {
  let fail = true;
  const f = fixture<typeof import('./CaptionsPanelBoundary')>(
    './CaptionsPanelBoundary.tsx',
    {},
    './CaptionsPanel',
    () => {
      if (fail) throw Error('Synthetic unavailable');
      return { CaptionsPanel: Panel };
    },
  );
  const props = { postId: id, videos: [{ id, tracks: [] }] };
  const render = () => f.render(() => f.mod.CaptionsPanelBoundary(props));
  const initial = render();
  expect(find(initial, (n) => n.type === 'h2')?.props.children).toBe('captions.title');
  expect(find(initial, (n) => n.props.role === 'status')?.props.children).toBe('common.loading');
  await settle();
  expect(find(render(), (n) => n.props.role === 'alert')).toBeDefined();
  expect(f.reads()).toBe(1);
  fail = false;
  click(button(render(), 'common.retry'));
  expect(find(render(), (n) => n.props.role === 'status')).toBeDefined();
  await settle();
  expect(find(render(), (n) => n.type === Panel)?.props).toEqual(props);
  expect(f.reads()).toBe(2);
});
