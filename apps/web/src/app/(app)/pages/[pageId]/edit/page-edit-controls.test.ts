import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as contact from '@/lib/page-contact';
import {
  pageSettingsValues,
  confirmedPageSettingsValues,
  requestedPageSettingsPatch,
  type PageSettingsValues,
} from '@/lib/page-settings-receipt';
import type { PageView } from '@/lib/types';
type Component = typeof import('./EditPageForm');
type Node = { type: unknown; props: Record<string, unknown> };
type Result = { saved?: boolean; code?: string; values?: PageSettingsValues };
const viewer = '11111111-1111-4111-8111-111111111111',
  pageId = '22222222-2222-4222-8222-222222222222',
  other = '33333333-3333-4333-8333-333333333333';
const page: PageView = {
  id: pageId,
  slug: 'synthetic',
  name: 'Original page',
  category: 'Education',
  description: 'Original description',
  ownerUserId: other,
  contactAddress: 'Old address',
  contactPhone: '+91 1234567890',
  ctaType: 'LEARN_MORE',
  ctaUrl: 'https://example.invalid/learn',
  viewerRole: 'ADMIN',
  state: 'PUBLISHED',
  verified: false,
  followerCount: 0,
  viewerFollows: false,
  canPublish: true,
  createdAt: '2026-12-25T00:00:00Z',
};
const baseline = pageSettingsValues(page, pageId);
if (!baseline) throw Error('Invalid fixture');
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
const compiled = ts.transpileModule(
  readFileSync(new URL('./EditPageForm.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
function fixture() {
  let index = 0,
    active: string | undefined = viewer;
  const slots: unknown[] = [];
  const update = vi.fn<(...args: unknown[]) => Promise<Result>>(),
    jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props });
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
    'next/link': { default: () => null },
    '@/i18n/client': { useT: () => String },
    '@/app/_post/reactions': { useReactionViewer: () => active },
    '@/lib/page-contact': contact,
    '@/lib/page-settings-receipt': { confirmedPageSettingsValues, requestedPageSettingsPatch },
    '../page-manage-actions': { updatePageSettings: update },
  };
  const exports = {} as Component;
  const load = compileFunction(compiled, ['exports', 'require']) as (
    out: Component,
    req: (key: string) => unknown,
  ) => void;
  load(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected page edit dependency ' + key);
    return deps[key];
  });
  function render() {
    index = 0;
    return descendants(
      exports.EditPageForm({
        page,
        viewerId: viewer,
        initialValues: baseline!,
      }),
    );
  }
  function change(field: string, value: string) {
    const node = render().find((n) => n.props.name === field);
    if (!node) throw Error('Missing controlled field');
    (node.props.onChange as (e: unknown) => void)({ target: { value } });
  }
  function submit() {
    const form = render().find((n) => n.type === 'form');
    if (!form) throw Error('Missing form');
    return form.props.onSubmit as (e: unknown) => void;
  }
  return {
    render,
    change,
    submit,
    update,
    retire() {
      active = other;
    },
  };
}
const event = { preventDefault: () => {} };
it('SSR fieldsets disabled until mounted; sparse CTA clear exact receipt preserves concurrent other contacts', async () => {
  const f = fixture();
  expect(
    f
      .render()
      .filter((n) => n.type === 'fieldset')
      .every((n) => n.props.disabled === true),
  ).toBe(true);
  f.render();
  f.change('ctaType', '');
  const result = deferred<Result>();
  f.update.mockReturnValueOnce(result.promise);
  const submit = f.submit();
  submit(event);
  submit(event);
  expect(f.update).toHaveBeenCalledExactlyOnceWith(pageId, viewer, page.slug, baseline, {
    ...baseline,
    ctaType: '',
  });
  result.resolve({
    saved: true,
    values: { ...baseline, ctaType: '', ctaUrl: '', contactAddress: 'Concurrent current address' },
  });
  await settle();
  const view = f.render();
  expect(view.find((n) => n.props.name === 'ctaType')?.props.value).toBe('');
  expect(view.find((n) => n.props.name === 'contactAddress')?.props.value).toBe(
    'Concurrent current address',
  );
  expect(view.find((n) => n.props.type === 'submit')?.props.disabled).toBe(true);
});
it('lost edit retains immutable draft and cannot replay, actual fresh review only', async () => {
  const f = fixture();
  f.render();
  f.change('name', 'Captured draft');
  const result = deferred<Result>();
  f.update.mockReturnValueOnce(result.promise);
  f.submit()(event);
  result.reject(new Error('lost'));
  await settle();
  const view = f.render();
  expect(view.find((n) => n.props.name === 'name')?.props.value).toBe('Captured draft');
  expect(view.filter((n) => n.type === 'fieldset').every((n) => n.props.disabled === true)).toBe(
    true,
  );
  expect(
    view.find((n) => n.type === 'a' && n.props.href === `/pages/${pageId}/edit`)?.props.target,
  ).toBe('_blank');
  f.submit()(event);
  expect(f.update).toHaveBeenCalledTimes(1);
});
it('mismatched saved receipt never clears draft; retired actor hides old scope', async () => {
  const f = fixture();
  f.render();
  f.change('ctaType', '');
  f.update.mockResolvedValueOnce({ saved: true, values: baseline });
  f.submit()(event);
  await settle();
  expect(f.render().find((n) => n.props.type === 'submit')?.props.disabled).toBe(true);
  expect(f.render().find((n) => n.props.name === 'ctaType')?.props.value).toBe('');
  f.retire();
  expect(f.render()).toEqual([]);
});
