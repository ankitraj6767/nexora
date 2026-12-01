import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '@/lib/api';
import { createPost, type ComposerState } from './actions';

vi.mock('@/lib/api', () => ({
  api: vi.fn(),
  ApiError: class extends Error {
    readonly fieldErrors: unknown[] = [];
    constructor(_status: number, _body: unknown, message: string) {
      super(message);
    }
    get readable() {
      return this.message;
    }
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

type Component = typeof import('./Composer').Composer;
type Ref = ((native: NativeForm | null) => (() => void) | void) | { current: NativeForm | null };
type Props = {
  children?: ReactNode;
  name?: string;
  defaultValue?: string;
  value?: string;
  ref?: Ref;
  role?: string;
  action?: (data: FormData) => Promise<void>;
  onChange?: (event: { target: { value: string } }) => void;
};

class NativeForm extends EventTarget {
  audience?: string;
  defaultAudience?: string;
  reset() {
    // ReactDOM's action completion calls native form.reset(). A native listener can cancel it.
    if (this.dispatchEvent(new Event('reset', { cancelable: true }))) {
      this.audience = this.defaultAudience;
    }
  }
}

const output = ts.transpileModule(
  readFileSync(new URL('./Composer.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'Composer.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(output, ['exports', 'require']) as (
  exports: { Composer: Component },
  dependency: (specifier: string) => unknown,
) => void;

function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}

function fixture() {
  const native = new NativeForm();
  const hooks: unknown[] = [];
  const effects: (() => void)[] = [];
  let at = 0;
  let state: ComposerState = {};
  let mounted = false;
  let hadAudience = false;
  let cleanup: (() => void) | undefined;
  const dependencies: Record<string, unknown> = {
    react: {
      useActionState: (action: typeof createPost) => [
        state,
        async (data: FormData) => {
          state = await action(state, data);
        },
        false,
      ],
      useState: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = initial;
        return [
          hooks[slot],
          (value: unknown) => {
            hooks[slot] = value;
          },
        ];
      },
      useRef: (current: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = { current };
        return hooks[slot];
      },
      useCallback: (callback: unknown) => callback,
      useEffect: (fn: () => void, next: unknown[]) => {
        const slot = at++;
        const prior = hooks[slot] as unknown[] | undefined;
        if (prior && next.every((value, index) => Object.is(value, prior[index]))) return;
        hooks[slot] = next;
        effects.push(fn);
      },
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': 'a',
    './actions': { createPost },
    './schedule-copy': {
      SCHEDULE_MIN_LEAD_MINUTES: 5,
      SCHEDULE_MAX_LEAD_DAYS: 30,
      localToInstant: () => '',
      toLocalInput: () => '',
    },
  };
  const compiled = {} as { Composer: Component };
  load(compiled, (key) => {
    if (!(key in dependencies)) throw new Error(`Unexpected dependency: ${key}`);
    return dependencies[key];
  });

  function render(replayAfterEffects = true) {
    at = 0;
    const nodes = elements(
      compiled.Composer({
        maxChars: 500,
        pages: [{ name: 'Fixture page', pageId: 'fixture-page' }],
      }),
    );
    const form = nodes.find(({ type }) => type === 'form')?.props;
    if (!form?.action) throw new Error('No normal form action');
    if (!mounted) {
      if (typeof form.ref === 'function') cleanup = form.ref(native) ?? undefined;
      else if (form.ref) form.ref.current = native;
      mounted = true;
    }
    const body = nodes.find(({ props }) => props.name === 'body')?.props;
    const author = nodes.find(({ props }) => props.name === 'authorPageId')?.props;
    const audience = nodes.find(({ props }) => props.name === 'audience')?.props;
    native.defaultAudience = audience ? (audience.defaultValue ?? 'PUBLIC') : undefined;
    if (audience?.value !== undefined || !hadAudience || !audience) {
      native.audience = audience?.value ?? native.defaultAudience;
    }
    hadAudience = Boolean(audience);
    const afterCommit = effects.splice(0);
    afterCommit.forEach((fn) => fn());
    if (replayAfterEffects && afterCommit.length > 0) return render(false);
    const submit = form.action;
    return {
      postBody: body?.value,
      selectedAudience: native.audience,
      error: nodes.find(({ props }) => props.role === 'alert')?.props.children,
      status: nodes.find(({ props }) => props.role === 'status')?.props.children,
      enter: (value: string) => body?.onChange?.({ target: { value } }),
      choose: (value: string) => {
        if (!audience) throw new Error('No personal audience selector');
        native.audience = value;
        audience.onChange?.({ target: { value } });
      },
      author: (value: string) => author?.onChange?.({ target: { value } }),
      submit: async () => {
        const payload = new FormData();
        if (body?.value !== undefined) payload.set('body', body.value);
        if (author?.value) payload.set('authorPageId', author.value);
        if (native.audience) payload.set('audience', native.audience);
        await submit(payload);
        // Effects run after the native form reset in ReactDOM's mutation commit.
        native.reset();
      },
    };
  }

  return { render, native, unmount: () => cleanup?.() };
}

beforeEach(() => vi.resetAllMocks());

describe('Studio contributor explicit personal post audience', () => {
  it('keeps a private draft private after a returned failure and on explicit retry', async () => {
    const form = fixture();
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(422, undefined, 'Synthetic validation refused the post'),
    );
    vi.mocked(api).mockResolvedValueOnce({ id: 'fixture-created', state: 'PUBLISHED' });
    form.render().enter('Local private draft');
    form.render().choose('PRIVATE');
    await form.render().submit();

    const rejected = form.render();
    expect(rejected.error).toBe('Synthetic validation refused the post');
    expect(rejected.postBody).toBe('Local private draft');
    expect(rejected.selectedAudience).toBe('PRIVATE');
    await rejected.submit();
    expect(api).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api).mock.calls.map((call) => call[1])).toEqual([
      { method: 'POST', body: { body: 'Local private draft', audience: 'PRIVATE' } },
      { method: 'POST', body: { body: 'Local private draft', audience: 'PRIVATE' } },
    ]);

    const acknowledged = form.render();
    expect(acknowledged.status).toBe('Posted.');
    expect(acknowledged.postBody).toBe('');
    expect(acknowledged.selectedAudience).toBe('PUBLIC');
  });

  it('never sends the personal audience for an explicitly selected page author', async () => {
    const form = fixture();
    vi.mocked(api).mockResolvedValueOnce({ id: 'fixture-created', state: 'PUBLISHED' });
    form.render().enter('Local page draft');
    form.render().choose('FRIENDS');
    form.render().author('fixture-page');
    const page = form.render();
    expect(page.selectedAudience).toBeUndefined();
    await page.submit();
    expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/posts', {
      method: 'POST',
      body: { body: 'Local page draft', authorPageId: 'fixture-page' },
    });
  });

  it('keeps the personal draft audience while the page-only audience control is absent', () => {
    const form = fixture();
    form.render().choose('CLOSE_FRIENDS');
    form.render().author('fixture-page');
    expect(form.render().selectedAudience).toBeUndefined();
    form.render().author('');
    expect(form.render().selectedAudience).toBe('CLOSE_FRIENDS');
    expect(api).not.toHaveBeenCalled();
  });

  it('cancels the browser reset only while this specific composer is mounted', () => {
    const form = fixture();
    form.render();
    const active = new Event('reset', { cancelable: true });
    form.native.dispatchEvent(active);
    expect(active.defaultPrevented).toBe(true);
    form.unmount();
    const inactive = new Event('reset', { cancelable: true });
    form.native.dispatchEvent(inactive);
    expect(inactive.defaultPrevented).toBe(false);
  });
});
