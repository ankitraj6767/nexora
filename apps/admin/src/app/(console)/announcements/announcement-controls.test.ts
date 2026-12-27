import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Announcement } from '@/lib/types';
import type { AnnouncementActionResult } from './actions';
import * as formats from '@/lib/format';
import * as display from './display';
import * as receipt from './receipt';
import * as listRead from './list-read';
import * as validate from '@/lib/validate';
import { ApiError } from '@/lib/api';
type Props = {
  children?: ReactNode;
  label?: string;
  disabled?: boolean;
  id?: string;
  value?: string;
  onChange?: (event: { target: { value: string } }) => void;
  onClick?: () => void;
  onConfirm?: () => Promise<void>;
  run?: (note: string) => Promise<AnnouncementActionResult>;
  onCurrent?: (snapshot: Announcement) => void;
  onUnconfirmed?: () => void;
  item?: Announcement;
  existing?: Announcement;
  title?: string;
};
const item: Announcement = {
  id: '00000000-0000-4000-8000-000000000001',
  title: 'Synthetic staff fixture',
  body: 'Synthetic body',
  severity: 'INFO',
  target: { platforms: ['admin'], countries: [], locales: [] },
  startsAt: '2027-01-01T12:00:00.123456Z',
  endsAt: '2027-01-02T12:00:00.123456Z',
  dismissible: true,
  status: 'SCHEDULED',
  createdBy: '00000000-0000-4000-8000-000000000002',
  updatedBy: '00000000-0000-4000-8000-000000000002',
  createdAt: '2026-12-25T12:00:00Z',
  updatedAt: '2026-12-25T12:00:00Z',
};
const create = vi.fn(),
  edit = vi.fn(),
  withdraw = vi.fn(),
  read = vi.fn(),
  refresh = vi.fn(),
  confirmed = vi.fn(),
  unconfirmed = vi.fn();
function loadModule(path: string, dependencies: Record<string, unknown>) {
  const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    fileName: path,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const load = compileFunction(source, ['exports', 'require']) as (
    exports: Record<string, unknown>,
    require: (name: string) => unknown,
  ) => void;
  const exports: Record<string, unknown> = {};
  load(exports, (name: string) => {
    if (!(name in dependencies)) throw Error(name);
    return dependencies[name];
  });
  return exports;
}
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture(kind: 'create' | 'edit' | 'withdraw') {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/limits': {
      ANNOUNCEMENT_BODY_MAX: 2000,
      ANNOUNCEMENT_TITLE_MAX: 200,
      JUSTIFICATION_MIN: 10,
      REASON_MAX: 500,
    },
    '@/lib/validate': { isUuid: (raw: unknown) => typeof raw === 'string' && raw === item.id },
    'next/navigation': { useRouter: () => ({ refresh }) },
    '../Confirm': { ConfirmButton: 'fixture-confirm', Feedback: 'fixture-feedback' },
    '../NoteAction': { NoteAction: 'fixture-note' },
    './actions': {
      createAnnouncement: create,
      updateAnnouncement: edit,
      withdrawAnnouncement: withdraw,
      readAnnouncement: read,
    },
    react: {
      useId: () => 'fixture',
      useRef: (v: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = { current: v };
        return hooks[i];
      },
      useState: (v: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = v;
        return [
          hooks[i],
          (next: unknown) => {
            hooks[i] = next;
          },
        ];
      },
    },
  };
  const form =
    kind === 'withdraw'
      ? (loadModule('./WithdrawAnnouncement.tsx', deps)
          .WithdrawAnnouncement as typeof import('./WithdrawAnnouncement').WithdrawAnnouncement)
      : (loadModule('./AnnouncementForm.tsx', deps)
          .AnnouncementForm as typeof import('./AnnouncementForm').AnnouncementForm);
  return {
    render: () => {
      at = 0;
      const node =
        kind === 'withdraw'
          ? form({ item })
          : (form as typeof import('./AnnouncementForm').AnnouncementForm)({
              existing: kind === 'edit' ? item : undefined,
              onCurrent: confirmed,
              onUnconfirmed: unconfirmed,
            });
      const nodes = elements(node);
      return {
        field: (name: string) =>
          nodes.find((n) => n.props.id === `fixture-${name}` && n.props.onChange)?.props,
        control: () =>
          nodes.find((n) => ['fixture-confirm', 'fixture-note'].includes(String(n.type)))?.props,
        read: () =>
          nodes.find((n) => n.type === 'button' && n.props.children === 'Read current announcement')
            ?.props,
      };
    },
  };
}
beforeEach(() => vi.resetAllMocks());
it('uncertain create locks a second send and keeps the original draft', async () => {
  const f = fixture('create');
  f
    .render()
    .field('title')
    ?.onChange?.({ target: { value: item.title } });
  f
    .render()
    .field('body')
    ?.onChange?.({ target: { value: item.body } });
  create.mockResolvedValue({ kind: 'unconfirmed' });
  const confirm = f.render().control()?.onConfirm;
  await Promise.all([confirm?.(), confirm?.()]);
  expect(create).toHaveBeenCalledTimes(1);
  expect(f.render().control()?.disabled).toBe(true);
  expect(f.render().field('body')?.value).toBe(item.body);
});
it('uncertain edit cannot replay; readback preserves draft and untouched microseconds', async () => {
  const f = fixture('edit');
  f
    .render()
    .field('body')
    ?.onChange?.({ target: { value: 'Retained synthetic body draft' } });
  edit.mockRejectedValue(new Error('transport'));
  const confirm = f.render().control()?.onConfirm;
  await Promise.all([confirm?.(), confirm?.()]);
  expect(edit).toHaveBeenCalledExactlyOnceWith(
    item,
    expect.objectContaining({
      body: 'Retained synthetic body draft',
      startsAt: '',
      endsAt: undefined,
    }),
  );
  expect(f.render().control()?.disabled).toBe(true);
  expect(unconfirmed).toHaveBeenCalledTimes(1);
  expect(confirmed).not.toHaveBeenCalled();
  read.mockResolvedValue({ announcement: { ...item, body: 'Current server body' } });
  f.render().read()?.onClick?.();
  await vi.waitFor(() => expect(f.render().control()?.disabled).toBe(false));
  expect(read).toHaveBeenCalledExactlyOnceWith(item);
  expect(confirmed).toHaveBeenCalledExactlyOnceWith({ ...item, body: 'Current server body' });
  expect(f.render().field('body')?.value).toBe('Retained synthetic body draft');
  expect(edit).toHaveBeenCalledTimes(1);
});
it('lost withdraw receipt blocks further action, terminal read is not a replay or old write attribution', async () => {
  const f = fixture('withdraw');
  withdraw.mockRejectedValue(new Error('transport'));
  const run = f.render().control()?.run;
  await Promise.all([run?.('Synthetic terminal reason'), run?.('Synthetic duplicate reason')]);
  expect(withdraw).toHaveBeenCalledExactlyOnceWith(item, 'Synthetic terminal reason');
  expect(f.render().control()?.disabled).toBe(true);
  read.mockResolvedValue({
    announcement: { ...item, status: 'WITHDRAWN', withdrawnAt: item.updatedAt },
  });
  f.render().read()?.onClick?.();
  await vi.waitFor(() => expect(read).toHaveBeenCalledExactlyOnceWith(item));
  expect(f.render().control()?.disabled).toBe(true);
  expect(withdraw).toHaveBeenCalledTimes(1);
});

it('exact saved readback supplies shared detail snapshot without triggering Flight refresh', async () => {
  const f = fixture('edit');
  const saved = { ...item, body: 'Independent native read' };
  edit.mockResolvedValue({ announcement: saved, success: 'Saved.' });
  await f.render().control()?.onConfirm?.();
  expect(confirmed).toHaveBeenCalledExactlyOnceWith(saved);
  expect(unconfirmed).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});

it('shared detail uses exact read for viewer preview and withdrawal; unknown hides stale preview/actions', () => {
  let at = 0;
  const hooks: unknown[] = [];
  const detail = loadModule('./AnnouncementDetail.tsx', {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': { default: 'fixture-link' },
    '@/lib/format': formats,
    './display': display,
    '../Panel': { Panel: 'fixture-panel', ErrorState: 'fixture-error' },
    './AnnouncementForm': { AnnouncementForm: 'fixture-edit' },
    './WithdrawAnnouncement': { WithdrawAnnouncement: 'fixture-withdraw' },
    react: {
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
  }).AnnouncementDetail as typeof import('./AnnouncementDetail').AnnouncementDetail;
  const render = () => {
    at = 0;
    return elements(detail({ initial: item }));
  };
  const preview = () =>
    render().find((n) => n.type === 'fixture-panel' && n.props.title === 'As viewers see it');
  expect(elements(preview()).some((n) => n.props.children === item.body)).toBe(true);
  const editControl = () => render().find((n) => n.type === 'fixture-edit')?.props;
  editControl()?.onUnconfirmed?.();
  expect(elements(preview()).some((n) => n.type === 'fixture-error')).toBe(true);
  expect(elements(preview()).some((n) => n.props.children === item.body)).toBe(false);
  expect(render().some((n) => n.type === 'fixture-withdraw')).toBe(false);
  expect(editControl()?.existing).toEqual(item);
  const fresh = {
    ...item,
    title: 'New current title',
    body: 'New durable viewer body',
    dismissals: 3,
  };
  editControl()?.onCurrent?.(fresh);
  expect(elements(preview()).some((n) => n.props.children === fresh.body)).toBe(true);
  expect(render().find((n) => n.type === 'fixture-withdraw')?.props.item).toEqual(fresh);
  expect(editControl()?.existing).toEqual(fresh);
});

it('detail page requires native200 exact route id and offers no controls for another or refused snapshot', async () => {
  const api = vi.fn();
  const detailRead = loadModule('./[announcementId]/detail-read.ts', {
    '@/lib/api': { api, ApiError, redirectUnauthenticated: vi.fn() },
    '@/lib/validate': validate,
    '../receipt': receipt,
    '../list-read': listRead,
  });
  const page = loadModule('./[announcementId]/page.tsx', {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/navigation': { notFound: vi.fn() },
    '@/lib/api': { api, ApiError, redirectUnauthenticated: vi.fn() },
    '../../Panel': {
      Panel: 'fixture-panel',
      NoAccess: 'fixture-denied',
      ErrorState: 'fixture-error',
    },
    '../AnnouncementDetail': { AnnouncementDetail: 'fixture-detail' },
    './detail-read': detailRead,
  }).default as typeof import('./[announcementId]/page').default;
  const render = async () =>
    elements(await page({ params: Promise.resolve({ announcementId: item.id }) }));
  api.mockResolvedValueOnce({ ...item, id: item.createdBy, dismissals: 0 });
  expect((await render()).some((n) => n.type === 'fixture-error')).toBe(true);
  expect(api).toHaveBeenNthCalledWith(1, `/api/v1/admin/announcements/${item.id}`, {
    expectedStatus: 200,
    cache: 'no-store',
  });
  api.mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
  );
  expect((await render()).some((n) => n.type === 'fixture-denied')).toBe(true);
  api.mockResolvedValueOnce({ ...item, dismissals: 0 });
  expect((await render()).some((n) => n.type === 'fixture-detail')).toBe(true);
});
