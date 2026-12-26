import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';

const post = '11111111-1111-4111-8111-111111111111';
const viewer = '22222222-2222-4222-8222-222222222222';
const id = '33333333-3333-4333-8333-333333333333';
const other = '44444444-4444-4444-8444-444444444444';
const source = ts.transpileModule(
  readFileSync(new URL('./useCommentRowOperation.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;
type Result = { ok: boolean; code?: string };
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
async function settle() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}
function mount() {
  let cursor = 0;
  let activeViewer = viewer;
  const slots: unknown[] = [];
  const deps: Record<string, unknown> = {
    react: {
      useState(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (next: unknown) => {
            slots[i] =
              typeof next === 'function' ? (next as (p: unknown) => unknown)(slots[i]) : next;
          },
        ];
      },
      useRef(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i];
      },
      useEffect: (fn: () => void | (() => void)) => {
        fn();
      },
    },
    '@/i18n/client': { useT: () => (key: string) => key },
    '@/app/_post/reactions': { useReactionViewer: () => activeViewer },
  };
  const exports = {} as typeof import('./useCommentRowOperation');
  const load = compileFunction(source, ['exports', 'require']) as (
    mod: typeof exports,
    require: (key: string) => unknown,
  ) => void;
  load(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected comment row fixture ' + key);
    return deps[key];
  });
  return {
    resolve: exports.resolveCommentReaction,
    render: () => {
      cursor = 0;
      return exports.useCommentRowOperation(post, id, viewer);
    },
    retire: () => {
      activeViewer = other;
    },
  };
}
it('authoritative reaction receipt persists through known stale source, but never overrides genuine changed source or acknowledgment', () => {
  const resolveCommentReaction = mount().resolve;
  const before = { count: 0, own: null };
  const confirmed = { count: 1, own: 'LIKE' };
  const snapshot = { previous: [before], receipt: confirmed };
  expect(resolveCommentReaction({ ...before }, snapshot)).toEqual({
    shown: confirmed,
    retire: false,
  });
  expect(resolveCommentReaction({ ...confirmed }, snapshot)).toEqual({
    shown: confirmed,
    retire: true,
  });
  const changed = { count: 4, own: 'LOVE' };
  expect(resolveCommentReaction(changed, snapshot)).toEqual({ shown: changed, retire: true });
});
it('synchronous lock prevents repeated mutation and unknown receipt remains read-only', async () => {
  const f = mount();
  const result = deferred<Result>();
  const action = vi.fn(() => result.promise),
    confirmed = vi.fn();
  const run = f.render().run;
  run(action, confirmed);
  run(action, confirmed);
  expect(action).toHaveBeenCalledTimes(1);
  expect(f.render().busy).toBe(true);
  result.resolve({ ok: false, code: 'COMMENT_WRITE_UNCONFIRMED' });
  await settle();
  expect(f.render()).toMatchObject({ busy: false, unconfirmed: true, frozen: true });
  f.render().run(action, confirmed);
  expect(action).toHaveBeenCalledTimes(1);
  expect(confirmed).not.toHaveBeenCalled();
});
it('retired owner ignores late result and cannot mutate old comment; definite refusal releases local operation', async () => {
  const f = mount();
  const result = deferred<Result>();
  const action = vi.fn(() => result.promise),
    confirmed = vi.fn();
  f.render().run(action, confirmed);
  f.retire();
  f.render();
  result.resolve({ ok: true });
  await settle();
  expect(f.render().ownerMatches).toBe(false);
  expect(confirmed).not.toHaveBeenCalled();
  f.render().run(action, confirmed);
  expect(action).toHaveBeenCalledTimes(1);
  const g = mount();
  const rejected = vi.fn(() => Promise.resolve({ ok: false, error: 'Definite refusal' }));
  g.render().run(rejected, confirmed);
  await settle();
  expect(g.render()).toMatchObject({
    busy: false,
    unconfirmed: false,
    frozen: false,
    error: 'Definite refusal',
  });
});
