import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as receipts from './composer-suggestion-receipt';
import type { SuggestionResult } from './composer-suggestion-receipt';
type Hook = typeof import('./useComposerSuggestions').useComposerSuggestions;
const output = ts.transpileModule(
  readFileSync(new URL('./useComposerSuggestions.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;
const load = compileFunction(output, ['exports', 'require']) as (
  exports: { useComposerSuggestions: Hook },
  dependency: (name: string) => unknown,
) => void;
const owner = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const success = (value: string): SuggestionResult => ({ items: [{ value }], partial: false });
function fixture() {
  let at = 0,
    body = '',
    actor = owner,
    enabled = true;
  const hooks: unknown[] = [];
  const effects: (() => void)[] = [];
  const lookup =
    vi.fn<(owner: string, sigil: string, query: string) => Promise<SuggestionResult>>();
  const textarea = {
    value: '',
    selectionStart: 0,
    selectionEnd: 0,
    focus: vi.fn(),
    setSelectionRange: vi.fn(),
  };
  const ref = { current: textarea as unknown as HTMLTextAreaElement };
  const api = {} as { useComposerSuggestions: Hook };
  load(api, (name) => {
    if (name === './composer-suggestion-receipt') return receipts;
    if (name === './composer-suggestion-actions') return { suggestComposer: lookup };
    if (name !== 'react') throw Error('Unexpected hook dependency: ' + name);
    return {
      useState(initial: unknown) {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = initial;
        return [
          hooks[slot],
          (value: unknown) => {
            hooks[slot] = value;
          },
        ];
      },
      useRef(current: unknown) {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = { current };
        return hooks[slot];
      },
      useEffect(fn: () => (() => void) | void, deps: unknown[]) {
        const slot = at++;
        const prev = hooks[slot] as { deps: unknown[]; cleanup?: () => void } | undefined;
        if (prev?.deps.length === deps.length && deps.every((v, i) => Object.is(v, prev.deps[i])))
          return;
        effects.push(() => {
          prev?.cleanup?.();
          hooks[slot] = { deps, cleanup: fn() };
        });
      },
    };
  });
  function render() {
    at = 0;
    const value = api.useComposerSuggestions(
      ref,
      body,
      (next) => {
        body = next;
        textarea.value = next;
      },
      actor,
      enabled,
      500,
    );
    effects.splice(0).forEach((fn) => fn());
    return value;
  }
  function type(text: string, caret = text.length) {
    const before = render();
    body = text;
    textarea.value = text;
    textarea.selectionStart = caret;
    textarea.selectionEnd = caret;
    before.input(ref.current);
    return render();
  }
  function key(key: string, isComposing = false) {
    const preventDefault = vi.fn();
    render().onKeyDown({
      currentTarget: ref.current,
      key,
      nativeEvent: { isComposing },
      preventDefault,
    } as unknown as React.KeyboardEvent<HTMLTextAreaElement>);
    return { preventDefault, next: render() };
  }
  return {
    render,
    lookup,
    type,
    key,
    ref,
    body: () => body,
    setOwner(value: string) {
      actor = value;
      return render();
    },
    disable() {
      enabled = false;
      return render();
    },
  };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it('debounces only explicit caret tokens and rejects late results from older text', async () => {
  const f = fixture();
  let resolve!: (value: SuggestionResult) => void;
  f.lookup
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    )
    .mockResolvedValueOnce(success('new_user'));
  f.type('@old');
  await vi.advanceTimersByTimeAsync(249);
  expect(f.lookup).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(f.lookup).toHaveBeenCalledWith(owner, '@', 'old');
  f.type('@new');
  resolve(success('old_user'));
  await Promise.resolve();
  expect(f.render().items).toEqual([]);
  await vi.advanceTimersByTimeAsync(250);
  expect(f.render().items).toEqual([{ value: 'new_user' }]);
  expect(f.body()).toBe('@new');
});
it('retired owner or disabled draft cannot choose an old list', async () => {
  const f = fixture();
  f.lookup
    .mockResolvedValueOnce(success('synthetic_user'))
    .mockResolvedValueOnce(success('synthetic_other'));
  f.type('@syn');
  await vi.advanceTimersByTimeAsync(250);
  const old = f.render();
  expect(old.open).toBe(true);
  expect(f.setOwner(other).open).toBe(false);
  old.choose({ value: 'synthetic_user' });
  expect(f.body()).toBe('@syn');
  await vi.advanceTimersByTimeAsync(250);
  expect(f.lookup).toHaveBeenCalledTimes(1);
  expect(f.render().open).toBe(false);
  f.type('@syn');
  await vi.advanceTimersByTimeAsync(250);
  expect(f.render().open).toBe(true);
  const another = f.render();
  expect(f.disable().open).toBe(false);
  another.choose({ value: 'synthetic_other' });
  expect(f.body()).toBe('@syn');
});
it('explicit keyboard selection inserts only selected token; escape and IME retire suggestions', async () => {
  const f = fixture();
  f.lookup.mockResolvedValue({
    items: [{ value: 'synthetic_one' }, { value: 'synthetic_two' }],
    partial: true,
  });
  f.type('@syn');
  await vi.advanceTimersByTimeAsync(250);
  expect(f.render().partial).toBe(true);
  expect(f.key('Enter', true).preventDefault).not.toHaveBeenCalled();
  expect(f.body()).toBe('@syn');
  expect(f.key('ArrowDown').next.active).toBe(1);
  expect(f.key('Enter').preventDefault).toHaveBeenCalledOnce();
  expect(f.body()).toBe('@synthetic_two ');
  expect(f.render().open).toBe(false);
  f.type('@syn');
  await vi.advanceTimersByTimeAsync(250);
  expect(f.key('Escape').next.open).toBe(false);
  f.type('@syn');
  await vi.advanceTimersByTimeAsync(250);
  expect(f.lookup).toHaveBeenCalledTimes(2);
  f.render().startComposition();
  f.type('#tag');
  await vi.advanceTimersByTimeAsync(250);
  expect(f.lookup).toHaveBeenCalledTimes(2);
  f.render().endComposition(f.ref.current);
  f.render();
  await vi.advanceTimersByTimeAsync(250);
  expect(f.lookup).toHaveBeenLastCalledWith(owner, '#', 'tag');
});
