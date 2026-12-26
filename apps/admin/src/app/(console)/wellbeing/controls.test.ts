import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import * as formats from '@/lib/format';
import * as preferences from './preferences';
import type { Preference } from './preferences';

type Props = {
  children?: ReactNode;
  disabled?: boolean;
  label?: string;
  title?: string;
  role?: string;
  dateTime?: string;
  onClick?: () => void;
  onConfirm?: () => Promise<void>;
};
const actor = '00000000-0000-4000-8000-000000000001';
const row: Preference = {
  preferenceId: '00000000-0000-4000-8000-000000000002',
  category: 'GRAPHIC_VIOLENCE',
  expiresAt: '2099-01-01T00:00:00Z',
};
const optIn = vi.fn(),
  optOut = vi.fn(),
  reload = vi.fn(),
  read = vi.fn();
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function contents(node: ReactNode): string {
  if (typeof node === 'string') return node;
  return isValidElement<Props>(node)
    ? Children.toArray(node.props.children).map(contents).join('')
    : '';
}
function fixture() {
  let at = 0;
  const hooks: unknown[] = [];
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/format': formats,
    './preferences': preferences,
    './actions': { optInCategory: optIn, optOutCategory: optOut },
    '../Confirm': { ConfirmButton: 'fixture-confirm' },
    react: {
      useRef: (value: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = { current: value };
        return hooks[i];
      },
      useState: (value: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = value;
        return [
          hooks[i],
          (next: unknown) => {
            hooks[i] = next;
          },
        ];
      },
    },
  };
  const source = ts.transpileModule(
    readFileSync(new URL('./PreferenceControls.tsx', import.meta.url), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  const exports = {} as {
    PreferenceControls: (props: { actorId: string; initial: Preference[] }) => ReactNode;
  };
  (
    compileFunction(source, ['exports', 'require', 'window']) as (
      exports: object,
      dep: (name: string) => unknown,
      window: object,
    ) => void
  )(
    exports,
    (name: string) => {
      if (!(name in deps)) throw new Error('Unexpected fixture dependency ' + name);
      return deps[name];
    },
    { location: { reload } },
  );
  return () => {
    at = 0;
    return elements(exports.PreferenceControls({ actorId: actor, initial: [row] }));
  };
}
beforeEach(() => vi.resetAllMocks());
it('shows recorded temporary expiry, uses explicit current-generation removal, preserves receipt', async () => {
  const render = fixture();
  expect(render().find((e) => e.type === 'time')?.props.dateTime).toBe(row.expiresAt);
  const remove = render().find((e) => e.props.label === 'Remove Graphic violence opt-out');
  expect(remove?.props.title).toBe('Allow Graphic violence reviews again?');
  expect(
    render().some((e) => e.type === 'button' && contents(e) === 'Opt out of Graphic violence'),
  ).toBe(false);
  optIn.mockResolvedValueOnce({
    status: 'confirmed',
    preferences: [],
    message: 'Opt-out removed.',
  });
  await remove?.props.onConfirm?.();
  expect(optIn).toHaveBeenCalledExactlyOnceWith(actor, row);
  expect(
    render().find((e) => e.props.role === 'status') &&
      contents(render().find((e) => e.props.role === 'status')),
  ).toBe('Opt-out removed.');
  expect(
    render().some((e) => e.type === 'button' && contents(e) === 'Opt out of Graphic violence'),
  ).toBe(true);
});
it('unconfirmed addition locks controls and offers read-only refresh without replay', async () => {
  const render = fixture();
  optOut.mockResolvedValueOnce({ status: 'unconfirmed', message: 'Refresh before changing.' });
  const button = render().find(
    (e) => e.type === 'button' && contents(e) === 'Opt out of Child safety',
  );
  expect(button?.props.onClick).toBeTypeOf('function');
  button?.props.onClick?.();
  await Promise.resolve();
  expect(optOut).toHaveBeenCalledExactlyOnceWith(actor, 'CHILD_SAFETY');
  expect(
    render()
      .filter((e) => e.type === 'button' && contents(e).startsWith('Opt out'))
      .every((e) => e.props.disabled),
  ).toBe(true);
  expect(render().find((e) => e.type === 'fixture-confirm')?.props.disabled).toBe(true);
  const refresh = render().find(
    (e) => e.type === 'button' && contents(e) === 'Refresh my preferences',
  );
  expect(refresh?.props.onClick).toBeTypeOf('function');
  refresh?.props.onClick?.();
  expect(reload).toHaveBeenCalledTimes(1);
  expect(optOut).toHaveBeenCalledTimes(1);
  expect(optIn).not.toHaveBeenCalled();
});

async function page(state: unknown) {
  read.mockResolvedValueOnce(state);
  const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': { default: 'fixture-link' },
    '../Panel': { Panel: 'fixture-panel', NoAccess: 'fixture-denied', ErrorState: 'fixture-error' },
    './read': { readWellbeing: read },
    './PreferenceControls': { PreferenceControls: 'fixture-controls' },
  };
  const exports = {} as { default: () => Promise<ReactNode> };
  (
    compileFunction(source, ['exports', 'require']) as (
      exports: object,
      dep: (name: string) => unknown,
    ) => void
  )(exports, (name: string) => {
    if (!(name in deps)) throw new Error('Unexpected fixture dependency ' + name);
    return deps[name];
  });
  return elements(await exports.default());
}
it('denied and unavailable never display empty editable controls; ready only current own', async () => {
  const denied = await page({ status: 'denied' });
  expect(denied.some((e) => e.type === 'fixture-denied')).toBe(true);
  expect(denied.some((e) => e.type === 'fixture-controls')).toBe(false);
  const unavailable = await page({ status: 'unavailable' });
  expect(unavailable.some((e) => e.type === 'fixture-error')).toBe(true);
  expect(unavailable.some((e) => e.type === 'fixture-controls')).toBe(false);
  const ready = await page({ status: 'ready', actorId: actor, preferences: [row] });
  expect(ready.find((e) => e.type === 'fixture-controls')?.props).toEqual({
    actorId: actor,
    initial: [row],
  });
});
