import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { pageCreateId } from '@/lib/page-create-receipt';
type Component = typeof import('./CreatePageForm');
type Node = { type: unknown; props: Record<string, unknown> };
type Result = { ok: boolean; pageId?: string; code?: string };
const viewer = '11111111-1111-4111-8111-111111111111',
  id = '22222222-2222-4222-8222-222222222222',
  other = '33333333-3333-4333-8333-333333333333';
function deferred<T>() {
  let resolve: (v: T) => void = () => {},
    reject: (e: Error) => void = () => {};
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function settle() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}
function descendants(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(descendants);
  if (!value || typeof value !== 'object' || !('type' in value) || !('props' in value)) return [];
  const n = value as Node;
  return [n, ...descendants(n.props.children)];
}
function compile(path: string) {
  return ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
}
function fixture() {
  let index = 0,
    active: string | undefined = viewer;
  const slots: unknown[] = [];
  const create = vi.fn<(...args: unknown[]) => Promise<Result>>(),
    assign = vi.fn();
  const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props });
  const react = {
    useState(initial: unknown) {
      const i = index++;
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
      const i = index++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i];
    },
    useEffect(effect: () => unknown) {
      effect();
    },
  };
  const deps: Record<string, unknown> = {
    react,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: Symbol('fragment') },
    '@/i18n/client': { useT: () => String },
    '@/app/_post/reactions': { useReactionViewer: () => active },
    '@/lib/page-create-receipt': { pageCreateId },
    '../../pages-actions': { createPage: create },
  };
  const exports = {} as Component;
  const load = compileFunction(compile('./CreatePageForm.tsx'), [
    'exports',
    'require',
    'window',
  ]) as (
    out: Component,
    req: (key: string) => unknown,
    win: { location: { assign: typeof assign } },
  ) => void;
  load(
    exports,
    (key) => {
      if (!(key in deps)) throw Error('Unexpected create dependency ' + key);
      return deps[key];
    },
    { location: { assign } },
  );
  function render() {
    index = 0;
    return descendants(exports.CreatePageForm({ viewerId: viewer }));
  }
  function change(name: string, value: string) {
    const node = render().find((n) => n.props.name === name);
    if (!node) throw Error('Missing controlled field');
    (node.props.onChange as (e: unknown) => void)({ target: { value } });
  }
  function fill() {
    render();
    change('name', 'Synthetic draft');
    change('slug', 'synthetic-address');
    change('category', 'Education');
    change('description', 'Synthetic description');
  }
  function submit() {
    const form = render().find((n) => n.type === 'form');
    if (!form) throw Error('Missing form');
    return form.props.onSubmit as (e: unknown) => void;
  }
  return {
    render,
    fill,
    submit,
    create,
    assign,
    retire() {
      active = other;
    },
  };
}
const click = { preventDefault: () => {} };
it('SSR form starts inactive until hydration; lost receipt freezes original controlled draft, explicit managed review only', async () => {
  const f = fixture();
  expect(f.render().find((n) => n.props.type === 'submit')?.props.disabled).toBe(true);
  f.fill();
  const result = deferred<Result>();
  f.create.mockReturnValueOnce(result.promise);
  const submit = f.submit();
  submit(click);
  submit(click);
  expect(f.create).toHaveBeenCalledExactlyOnceWith(viewer, {
    name: 'Synthetic draft',
    slug: 'synthetic-address',
    category: 'Education',
    description: 'Synthetic description',
  });
  result.reject(new Error('lost'));
  await settle();
  const view = f.render();
  for (const field of ['name', 'slug', 'category', 'description'])
    expect(view.find((n) => n.props.name === field)?.props.readOnly).toBe(true);
  expect(view.find((n) => n.props.name === 'description')?.props.value).toBe(
    'Synthetic description',
  );
  expect(view.find((n) => n.props.type === 'submit')?.props.disabled).toBe(true);
  expect(view.find((n) => n.type === 'a' && n.props.href === '/pages/managed')?.props.target).toBe(
    '_blank',
  );
  expect(f.assign).not.toHaveBeenCalled();
  f.submit()(click);
  expect(f.create).toHaveBeenCalledTimes(1);
});
it('exact confirmed native ID navigates once while confirmed draft remains locked', async () => {
  const f = fixture();
  f.fill();
  f.create.mockResolvedValueOnce({ ok: true, pageId: id });
  f.submit()(click);
  await settle();
  expect(f.assign).toHaveBeenCalledExactlyOnceWith(`/pages/${id}`);
  expect(f.render().find((n) => n.props.type === 'submit')?.props.disabled).toBe(true);
  f.submit()(click);
  expect(f.create).toHaveBeenCalledTimes(1);
});
it('retired actor cannot disclose late receipt or navigate', async () => {
  const f = fixture();
  f.fill();
  const result = deferred<Result>();
  f.create.mockReturnValueOnce(result.promise);
  f.submit()(click);
  f.retire();
  expect(f.render()).toEqual([]);
  result.resolve({ ok: true, pageId: id });
  await settle();
  expect(f.assign).not.toHaveBeenCalled();
  expect(f.render()).toEqual([]);
});
it('managed pages source is retired permanently when viewer scope changes', () => {
  type Scope = typeof import('../managed/ManagedPagesScope');
  let active = viewer,
    index = 0;
  const refs: unknown[] = [];
  const react = {
    useRef(value: unknown) {
      const i = index++;
      if (!(i in refs)) refs[i] = { current: value };
      return refs[i];
    },
  };
  const deps: Record<string, unknown> = {
    react,
    '@/app/_post/reactions': { useReactionViewer: () => active },
  };
  const exports = {} as Scope;
  const load = compileFunction(compile('../managed/ManagedPagesScope.tsx'), [
    'exports',
    'require',
  ]) as (out: Scope, req: (key: string) => unknown) => void;
  load(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected managed scope dependency ' + key);
    return deps[key];
  });
  const render = () => {
    index = 0;
    return exports.ManagedPagesScope({ viewerId: viewer, children: 'private draft row' });
  };
  expect(render()).toBe('private draft row');
  active = other;
  expect(render()).toBeNull();
  active = viewer;
  expect(render()).toBeNull();
});
