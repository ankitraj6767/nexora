import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { jsx, jsxs, Fragment } from 'react/jsx-runtime';
import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { savePost, unsavePost } from './bookmark-actions';
import type { SavedRowRemovalControl } from './saved/UnsaveButton';
import en from '@/i18n/messages/en.json';
import { createTranslator } from '@/i18n/translate';

vi.mock('@/lib/api', () => ({
  api: vi.fn(),
  ApiError: class extends Error {
    readonly status = 500;
    readonly code = 'UNKNOWN';
  },
}));
const viewer = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const postId = '33333333-3333-4333-8333-333333333333';
const t = createTranslator('en', en);
type Button = ReactElement<{
  disabled?: boolean;
  onClick: () => void;
  'aria-pressed'?: boolean;
  children: ReactNode;
}>;
function button(node: ReactNode, label: string): Button {
  function find(value: ReactNode): Button | undefined {
    if (Array.isArray(value)) return (value as ReactNode[]).map(find).find(Boolean);
    if (typeof value !== 'object' || !value || !('props' in value)) return undefined;
    const el = value as Button;
    return el.type === 'button' && el.props.children === label ? el : find(el.props.children);
  }
  const result = find(node);
  if (!result) throw Error(`Missing button ${label}`);
  return result;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function fixture(kind: 'detail' | 'list' | 'scope') {
  const path =
    kind === 'detail'
      ? '../(public)/p/[postId]/SaveButton.tsx'
      : kind === 'list'
        ? './saved/UnsaveButton.tsx'
        : './saved/SavedOwnerScope.tsx';
  const { outputText } = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    fileName: 'Control.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const slots: unknown[] = [];
  let i = 0;
  let activeOwner = viewer;
  let pending = false;
  let usedEffect = false;
  let cleanup: (() => void) | void;
  let continuation: Promise<void> | undefined;
  const location = { reload: vi.fn() };
  const imports: Record<string, unknown> = {
    'react/jsx-runtime': { jsx, jsxs, Fragment },
    '@/i18n/client': { useT: () => t },
    '@/app/_post/reactions': { useReactionViewer: () => activeOwner },
    '@/app/(app)/bookmark-actions': { savePost, unsavePost },
    '../bookmark-actions': { savePost, unsavePost },
    react: {
      useState(initial: unknown) {
        const slot = i++;
        if (!(slot in slots)) slots[slot] = initial;
        return [
          slots[slot],
          (v: unknown) => {
            slots[slot] = v;
          },
        ];
      },
      useRef(initial: unknown) {
        const slot = i++;
        if (!(slot in slots)) slots[slot] = { current: initial };
        return slots[slot];
      },
      useLayoutEffect(effect: () => () => void) {
        if (!usedEffect) {
          usedEffect = true;
          cleanup = effect();
        }
      },
      useTransition() {
        return [
          pending,
          (fn: () => Promise<void>) => {
            pending = true;
            continuation = fn().finally(() => {
              pending = false;
            });
          },
        ];
      },
    },
  };
  const exports: Record<
    string,
    (props: {
      postId: string;
      viewerId: string;
      initialSaved?: boolean;
      control?: SavedRowRemovalControl;
      children?: ReactNode;
    }) => ReactNode
  > = {};
  const compile = compileFunction(outputText, ['exports', 'require', 'window']) as (
    mod: typeof exports,
    load: (name: string) => unknown,
    win: { location: typeof location },
  ) => void;
  compile(
    exports,
    (name: string) => {
      if (!(name in imports)) throw new Error(`Unexpected dependency ${name}`);
      return imports[name];
    },
    { location },
  );
  return {
    render(initialSaved?: boolean, owner = viewer, control?: SavedRowRemovalControl) {
      i = 0;
      const component =
        exports[
          kind === 'detail' ? 'SaveButton' : kind === 'list' ? 'UnsaveButton' : 'SavedOwnerScope'
        ];
      if (!component) throw Error('Missing actual control');
      return component({
        postId,
        viewerId: owner,
        initialSaved,
        control,
        children: jsx('p', { children: 'PRIVATE SAVED LIST FIXTURE' }),
      });
    },
    switchOwner(next: string) {
      activeOwner = next;
    },
    unmount: () => cleanup?.(),
    wait: () => continuation,
    reload: location.reload,
  };
}
beforeEach(() => vi.resetAllMocks());

describe('actual private bookmark controls', () => {
  it('uses confirmed saved projection on initial detail load and removes instead of default re-saving', async () => {
    const f = fixture('detail');
    const initial = f.render(true);
    expect(button(initial, 'Saved').props['aria-pressed']).toBe(true);
    vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockResolvedValueOnce(undefined);
    button(initial, 'Saved').props.onClick();
    await f.wait();
    expect(button(f.render(true), 'Save').props['aria-pressed']).toBe(false);
    expect(api).toHaveBeenNthCalledWith(2, `/api/v1/posts/${postId}/bookmark`, {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
  });
  it('ordinary Save with a stale false projection preserves the atomic named collection and guards repeated clicks', async () => {
    const f = fixture('detail');
    const initial = f.render(false);
    const held = deferred<unknown>();
    vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockReturnValueOnce(held.promise);
    button(initial, 'Save').props.onClick();
    button(initial, 'Save').props.onClick();
    expect(button(f.render(false), 'Save').props.disabled).toBe(true);
    held.resolve({
      postId,
      created: false,
      collection: 'Learning',
      savedAt: '2026-01-01T00:00:00Z',
    });
    await f.wait();
    expect(button(f.render(false), 'Saved').props['aria-pressed']).toBe(true);
    expect(api).toHaveBeenNthCalledWith(2, `/api/v1/posts/${postId}/bookmark`, {
      method: 'PUT',
      body: { preserveExisting: true },
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    });
    expect(api).toHaveBeenCalledTimes(2);
  });
  it('an absent authoritative initial state is unavailable rather than inferred unsaved', () => {
    const f = fixture('detail');
    const view = f.render();
    expect(button(view, 'Save').props).toMatchObject({ disabled: true });
    expect(button(view, 'Save').props['aria-pressed']).toBeUndefined();
    button(view, 'Save').props.onClick();
    expect(api).not.toHaveBeenCalled();
    button(view, 'Review post').props.onClick();
    expect(f.reload).toHaveBeenCalledOnce();
  });
  it('keeps an ambiguous write locked without false pressed state, read-only review only', async () => {
    const f = fixture('detail');
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: viewer })
      .mockRejectedValueOnce(new Error('lost'));
    button(f.render(false), 'Save').props.onClick();
    await f.wait();
    const view = f.render(false);
    expect(renderToStaticMarkup(view)).toContain(
      'We couldn’t confirm this change to your saved posts.',
    );
    expect(button(view, 'Save').props.disabled).toBe(true);
    expect(button(view, 'Save').props['aria-pressed']).toBeUndefined();
    button(view, 'Save').props.onClick();
    expect(api).toHaveBeenCalledTimes(2);
    button(view, 'Review post').props.onClick();
    expect(f.reload).toHaveBeenCalledOnce();
  });
  it('retires prior owner and ignores a late saved receipt', async () => {
    const f = fixture('detail');
    const held = deferred<unknown>();
    vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockReturnValueOnce(held.promise);
    button(f.render(false), 'Save').props.onClick();
    f.switchOwner(other);
    expect(button(f.render(false), 'Save').props.disabled).toBe(true);
    held.resolve({ postId, created: true, savedAt: '2026-01-01T00:00:00Z' });
    await f.wait();
    expect(button(f.render(false), 'Save').props['aria-pressed']).toBeUndefined();
    f.switchOwner(viewer);
    expect(button(f.render(false), 'Save').props.disabled).toBe(true);
  });
  it('saved-list removal acknowledges only exact receipt and freezes lost response', async () => {
    const f = fixture('list');
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: viewer })
      .mockRejectedValueOnce(new Error('lost'));
    button(f.render(), 'Remove').props.onClick();
    await f.wait();
    const view = f.render();
    expect(renderToStaticMarkup(view)).not.toContain('Removed from saved.');
    expect(button(view, 'Remove').props.disabled).toBe(true);
    button(view, 'Remove').props.onClick();
    expect(api).toHaveBeenCalledTimes(2);
    button(view, 'Review saved posts').props.onClick();
    expect(f.reload).toHaveBeenCalledOnce();
  });
});

it('a stale saved-page owner scope does not keep any previous private saved rows or revive them on an account switch', () => {
  const f = fixture('scope');
  expect(renderToStaticMarkup(f.render())).toContain('PRIVATE SAVED LIST FIXTURE');
  f.switchOwner(other);
  expect(renderToStaticMarkup(f.render())).not.toContain('PRIVATE SAVED LIST FIXTURE');
  expect(button(f.render(), 'Review saved posts')).toBeDefined();
  f.switchOwner(viewer);
  expect(renderToStaticMarkup(f.render())).not.toContain('PRIVATE SAVED LIST FIXTURE');
  button(f.render(), 'Review saved posts').props.onClick();
  expect(f.reload).toHaveBeenCalledOnce();
});

it('controlled saved-row removal receives exact receipt once and refuses a sibling filing lock', async () => {
  const f = fixture('list');
  const blocked = { disabled: false, begin: vi.fn(() => false), settle: vi.fn() };
  button(f.render(undefined, viewer, blocked), 'Remove').props.onClick();
  expect(api).not.toHaveBeenCalled();
  expect(blocked.begin).toHaveBeenCalledOnce();
  const control = { disabled: false, begin: vi.fn(() => true), settle: vi.fn() };
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockResolvedValueOnce(undefined);
  const remove = button(f.render(undefined, viewer, control), 'Remove');
  remove.props.onClick();
  remove.props.onClick();
  await f.wait();
  expect(control.begin).toHaveBeenCalledOnce();
  expect(control.settle).toHaveBeenCalledExactlyOnceWith('confirmed');
  expect(api).toHaveBeenCalledTimes(2);
});
it('controlled saved-row uncertainty never claims confirmed removal or repeats', async () => {
  const f = fixture('list');
  const control = { disabled: false, begin: vi.fn(() => true), settle: vi.fn() };
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockRejectedValueOnce(new Error('lost'));
  const remove = button(f.render(undefined, viewer, control), 'Remove');
  remove.props.onClick();
  await f.wait();
  expect(control.settle).toHaveBeenCalledExactlyOnceWith('review');
  remove.props.onClick();
  expect(api).toHaveBeenCalledTimes(2);
});
