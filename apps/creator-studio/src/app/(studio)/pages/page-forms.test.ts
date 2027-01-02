import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import * as receipts from './page-receipt';
type Props = {
  children?: ReactNode;
  type?: string;
  role?: string;
  name?: string;
  value?: string;
  onClick?: () => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
  onChange?: (event: { target: { value: string } }) => void;
};
const owner = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000002';
const base = receipts.managedPage({
  id,
  ownerUserId: owner,
  viewerRole: 'ADMIN',
  state: 'DRAFT',
  slug: 'synthetic',
  name: 'Synthetic',
  category: 'Creator',
  description: 'Before',
})!;
const create = vi.fn(),
  checkCreate = vi.fn(),
  edit = vi.fn(),
  read = vi.fn(),
  state = vi.fn(),
  verification = vi.fn();
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture(
  path: string,
  componentName: string,
  componentProps: Record<string, unknown> = {},
) {
  const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    fileName: path,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': { default: 'a' },
    '@/components/ui': { PageStatePill: 'fixture-pill' },
    '../actions': {
      createPage: create,
      checkCreatedPage: checkCreate,
      updatePage: edit,
      readManagedPage: read,
      setPageState: state,
      requestVerification: verification,
    },
    '../page-receipt': receipts,
    react: {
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
      useRef: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = { current: initial };
        return hooks[slot];
      },
    },
  };
  const compiled: Record<string, (props: Record<string, unknown>) => ReactNode> = {};
  const load = compileFunction(source, ['exports', 'require']) as (
    exports: typeof compiled,
    require: (name: string) => unknown,
  ) => void;
  load(compiled, (name) => {
    if (!(name in deps)) throw new Error(name);
    return deps[name];
  });
  function render() {
    at = 0;
    const nodes = elements(compiled[componentName]!(componentProps));
    return {
      set: (name: string, value: string) =>
        nodes.find((n) => n.props.name === name)?.props.onChange?.({ target: { value } }),
      value: (name: string) => nodes.find((n) => n.props.name === name)?.props.value,
      click: (label: string) => {
        const fn = nodes.find((n) => n.type === 'button' && n.props.children === label)?.props
          .onClick;
        if (!fn) throw new Error(label);
        fn();
      },
      hasButton: (label: string) =>
        nodes.some((n) => n.type === 'button' && n.props.children === label),
      submit: () => {
        const fn = nodes.find((n) => n.type === 'form')?.props.onSubmit;
        if (!fn) throw new Error('form');
        fn({ preventDefault: () => {} });
      },
      status: nodes.find((n) => n.props.role === 'status')?.props.children,
      error: nodes.find((n) => n.props.role === 'alert')?.props.children,
    };
  }
  return { render };
}
beforeEach(() => vi.resetAllMocks());
it('create keeps entire draft after ambiguous write, checks unique address without replay', async () => {
  const view = fixture('./new/CreatePageForm.tsx', 'CreatePageForm');
  view.render().set('name', 'Synthetic');
  view.render().set('category', 'Creator');
  view.render().set('description', 'Before');
  create.mockResolvedValue({ check: true, error: 'Unknown' });
  const form = view.render();
  form.submit();
  form.submit();
  await settle();
  expect(create).toHaveBeenCalledTimes(1);
  expect(view.render().value('description')).toBe('Before');
  expect(view.render().hasButton('Create page')).toBe(false);
  checkCreate.mockResolvedValue({ saved: base });
  view.render().click('Check page address');
  await settle();
  expect(view.render().status).toBe('Draft page created.');
  expect(create).toHaveBeenCalledTimes(1);
});
it('edit retains dirty fields after uncertainty and does not overwrite current untouched contact', async () => {
  const view = fixture('./[pageId]/EditPageForm.tsx', 'EditPageForm', { page: base });
  view.render().set('description', 'Draft');
  edit.mockRejectedValue(Error('transport'));
  view.render().submit();
  await settle();
  read.mockResolvedValue({
    saved: {
      ...base,
      values: { ...base.values, description: 'Other', contactEmail: 'other@example.test' },
    },
  });
  view.render().click('Check page details');
  await settle();
  expect(view.render().value('description')).toBe('Draft');
  expect(view.render().value('contactEmail')).toBe('other@example.test');
  expect(view.render().error).toContain('retained');
  expect(edit).toHaveBeenCalledTimes(1);
});
it('state publication requires explicit confirmation and readback after ambiguous response', async () => {
  const view = fixture('./[pageId]/PageStateControl.tsx', 'PageStateControl', { page: base });
  view.render().click('Publish');
  expect(state).not.toHaveBeenCalled();
  state.mockRejectedValue(Error('transport'));
  const form = view.render();
  form.click('Confirm publish');
  form.click('Confirm publish');
  await settle();
  expect(state).toHaveBeenCalledTimes(1);
  expect(view.render().hasButton('Check page state')).toBe(true);
  read.mockResolvedValue({ saved: { ...base, state: 'PUBLISHED' } });
  view.render().click('Check page state');
  await settle();
  expect(view.render().status).toBe('Page published.');
  expect(state).toHaveBeenCalledTimes(1);
});
it('verification ambiguity retains references and offers history without retry', async () => {
  const view = fixture('./[pageId]/VerificationForm.tsx', 'VerificationForm', { pageId: id });
  view.render().set('evidence', 'Reference one\nReference two');
  verification.mockResolvedValue({ check: true, error: 'Unknown' });
  const form = view.render();
  form.submit();
  form.submit();
  await settle();
  expect(verification).toHaveBeenCalledExactlyOnceWith(id, 'Reference one\nReference two');
  expect(view.render().value('evidence')).toBe('Reference one\nReference two');
  expect(view.render().hasButton('Request verification')).toBe(false);
  expect(view.render().status).toBeUndefined();
});

it('selects a native action, retains its link for review, and clears link for contact action', async () => {
  const view = fixture('./[pageId]/EditPageForm.tsx', 'EditPageForm', { page: base });
  view.render().set('ctaType', 'SHOP_NOW');
  view.render().set('ctaUrl', 'https://example.test/shop');
  edit.mockResolvedValue({ check: true, error: 'Unknown' });
  view.render().submit();
  await settle();
  expect(edit).toHaveBeenCalledExactlyOnceWith(base, {
    ...base.values,
    ctaType: 'SHOP_NOW',
    ctaUrl: 'https://example.test/shop',
  });
  read.mockResolvedValue({ saved: base });
  view.render().click('Check page details');
  await settle();
  expect(view.render().value('ctaUrl')).toBe('https://example.test/shop');
  view.render().set('ctaType', 'CALL');
  expect(view.render().value('ctaUrl')).toBeUndefined();
  view.render().set('contactPhone', '+1234567890');
  edit.mockResolvedValue({
    saved: { ...base, values: { ...base.values, ctaType: 'CALL', contactPhone: '+1234567890' } },
  });
  view.render().submit();
  await settle();
  expect(edit).toHaveBeenLastCalledWith(base, {
    ...base.values,
    ctaType: 'CALL',
    ctaUrl: '',
    contactPhone: '+1234567890',
  });
});

it('business contact address is editable, preserves typed draft across uncertain save and uses explicit blank to clear', async () => {
  const page = { ...base, values: { ...base.values, contactAddress: 'Old address' } };
  const view = fixture('./[pageId]/EditPageForm.tsx', 'EditPageForm', { page });
  expect(view.render().value('contactAddress')).toBe('Old address');
  view.render().set('contactAddress', 'New address\nSecond line');
  edit.mockResolvedValue({ check: true, error: 'Unknown' });
  view.render().submit();
  await settle();
  expect(edit).toHaveBeenCalledExactlyOnceWith(page, {
    ...page.values,
    contactAddress: 'New address\nSecond line',
  });
  read.mockResolvedValue({
    saved: { ...page, values: { ...page.values, contactAddress: 'Concurrent address' } },
  });
  view.render().click('Check page details');
  await settle();
  expect(view.render().value('contactAddress')).toBe('New address\nSecond line');
  expect(view.render().error).toContain('retained');
  view.render().set('contactAddress', '');
  const current = { ...page, values: { ...page.values, contactAddress: 'Concurrent address' } };
  edit.mockResolvedValue({ saved: { ...page, values: { ...page.values, contactAddress: '' } } });
  view.render().submit();
  await settle();
  expect(edit).toHaveBeenLastCalledWith(current, { ...current.values, contactAddress: '' });
  expect(view.render().status).toBe('Page details saved.');
});
