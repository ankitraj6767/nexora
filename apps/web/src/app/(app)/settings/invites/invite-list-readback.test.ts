import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { absoluteTime } from '@/lib/format';
import * as limits from '@/lib/invites';
import en from '@/i18n/messages/en.json';
import { createTranslator } from '@/i18n/translate';
import * as revokeView from './invite-revoke-view';
import type { InviteListRead, InviteListRecovery } from './invite-readback';

const inviteId = '00000000-0000-4000-8000-000000000001';
const URL_ONLY_IN_FORM = 'https://fixture.invalid/join/ordinary-synthetic-token';
const empty: InviteListRead = { page: { items: [], nextCursor: null } };
const canonical: InviteListRead = {
  page: {
    items: [
      {
        id: inviteId,
        maxUses: 5,
        useCount: 0,
        status: 'ACTIVE',
        createdAt: '2026-12-01T00:00:00Z',
      },
    ],
  },
};
const owner = { userId: 'owner', binding: 'binding' };
const t = createTranslator('en', en);
const boundary = () => ({ pathname: '/settings/invites', search: '' });

function component<T>(
  file: string,
  name: string,
  dependencies: Record<string, unknown>,
  location: ReturnType<typeof boundary>,
): T {
  const { outputText } = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports: Record<string, unknown> = {};
  const load = compileFunction(outputText, ['exports', 'require', 'window']) as (
    output: Record<string, unknown>,
    require: (s: string) => unknown,
    win: { location: ReturnType<typeof boundary> },
  ) => void;
  load(
    exports,
    (specifier) => {
      if (specifier === 'react/jsx-runtime') return { Fragment, jsx, jsxs };
      if (specifier === '@/i18n/client') return { useT: () => t };
      if (!(specifier in dependencies)) throw new Error(`Unexpected dependency: ${specifier}`);
      return dependencies[specifier];
    },
    { location },
  );
  return exports[name] as T;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function hooks() {
  const slots: unknown[] = [];
  let offset = 0;
  let work: Promise<void> | undefined;
  let lastEffect: { deps: readonly unknown[]; clean?: () => void } | undefined;
  let queuedEffect: (() => void) | undefined;
  return {
    start: () => {
      offset = 0;
    },
    finish: () => {
      queuedEffect?.();
      queuedEffect = undefined;
    },
    work: () => work,
    unmount: () => {
      lastEffect?.clean?.();
      lastEffect = undefined;
    },
    react: {
      useState(initial: unknown) {
        const k = offset++;
        if (!(k in slots))
          slots[k] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
        return [
          slots[k],
          (value: unknown) => {
            slots[k] =
              typeof value === 'function'
                ? (value as (prior: unknown) => unknown)(slots[k])
                : value;
          },
        ];
      },
      useRef(initial: unknown) {
        const k = offset++;
        if (!(k in slots)) slots[k] = { current: initial };
        return slots[k];
      },
      useId: () => 'synthetic-id',
      useTransition: () => [
        false,
        (cb: () => Promise<void>) => {
          work = cb();
        },
      ],
      useEffect(cb: () => (() => void) | undefined, deps: readonly unknown[]) {
        if (lastEffect && deps.every((value, i) => value === lastEffect?.deps[i])) return;
        queuedEffect = () => {
          lastEffect?.clean?.();
          lastEffect = { deps, clean: cb() };
        };
      },
    },
  };
}

type Form = typeof import('./CreateInviteForm').CreateInviteForm;
type Panel = typeof import('./InviteLinksPanel').InviteLinksPanel;
type Element = ReactElement<{
  onSubmit?: (e: { preventDefault: () => void }) => void;
  children?: ReactNode;
}>;

function findForm(node: ReactNode): Element | undefined {
  if (Array.isArray(node)) {
    return (node as ReactNode[]).map(findForm).find(Boolean);
  }
  if (!node || typeof node !== 'object' || !('props' in node)) return;
  const element = node as Element;
  return element.type === 'form' ? element : findForm(element.props.children);
}

it('shows the one-time URL after exactly one confirmed mint and passes only ID without awaiting list', async () => {
  const location = boundary();
  const fixture = hooks();
  const createInvite = vi
    .fn()
    .mockResolvedValue({ ok: true, url: URL_ONLY_IN_FORM, invite: { id: inviteId } });
  const form = component<Form>(
    './CreateInviteForm.tsx',
    'CreateInviteForm',
    {
      react: fixture.react,
      '@/lib/invites': limits,
      './invite-actions': { createInvite },
      '../security/step-up-actions': {
        verifyCurrentStepUpScope: () => Promise.resolve({ ok: true }),
      },
    },
    location,
  );
  const onCreated = vi.fn();
  fixture.start();
  findForm(form({ owner, onCreated }))?.props.onSubmit?.({ preventDefault: vi.fn() });
  await fixture.work();
  expect(createInvite).toHaveBeenCalledTimes(1);
  expect(onCreated).toHaveBeenCalledExactlyOnceWith(inviteId);
  fixture.start();
  expect(renderToStaticMarkup(form({ owner, onCreated }))).toContain(URL_ONLY_IN_FORM);
});

function panelFixture(first = true) {
  let created: ((id: string) => void) | undefined;
  const acknowledgements = new Map<string, () => void>();
  const location = boundary();
  const fixture = hooks();
  const body = deferred<Awaited<ReturnType<InviteListRecovery>>>();
  const recover = vi.fn(() => body.promise);
  const panel = component<Panel>(
    './InviteLinksPanel.tsx',
    'InviteLinksPanel',
    {
      react: fixture.react,
      'next/link': {
        default: ({ children }: { children: ReactNode }) => createElement('a', null, children),
      },
      '@/lib/format': { absoluteTime },
      './CreateInviteForm': {
        CreateInviteForm: ({ onCreated }: { onCreated: (id: string) => void }) => {
          created = onCreated;
          return createElement('span', null, 'stable separate form');
        },
      },
      './invite-revoke-view': revokeView,
      './RevokeInviteButton': {
        RevokeInviteButton: ({
          inviteId: id,
          onRevoked,
        }: {
          inviteId: string;
          onRevoked?: () => void;
        }) => {
          if (onRevoked) acknowledgements.set(id, onRevoked);
          return null;
        },
      },
    },
    location,
  );
  const render = (initial = empty, action = first ? recover : undefined) => {
    fixture.start();
    const html = renderToStaticMarkup(panel({ initial, owner, recover: action, locale: 'en-US' }));
    fixture.finish();
    return html;
  };
  return {
    render,
    location,
    dismiss: fixture.unmount,
    mint: () => created?.(inviteId),
    body,
    recover,
    acknowledgeRevoke: (id: string) => acknowledgements.get(id)?.(),
  };
}

it('renders pending state, then canonical row once, without storing or querying the one-time URL', async () => {
  const s = panelFixture();
  expect(s.render()).toContain('No invite links yet');
  s.mint();
  expect(s.recover).not.toHaveBeenCalled();
  const pending = s.render();
  expect(pending).toContain('stable separate form');
  expect(pending).not.toContain('No invite links yet');
  await Promise.resolve();
  expect(s.recover).toHaveBeenCalledExactlyOnceWith(inviteId);
  s.render();
  expect(s.recover).toHaveBeenCalledTimes(1);
  s.body.resolve(canonical.page);
  await flush();
  const page = s.render();
  expect(page).toContain('0 of 5 uses');
  expect(page).not.toContain(URL_ONLY_IN_FORM);
  expect(page.match(/0 of 5 uses/g)).toHaveLength(1);
});

async function flush() {
  for (let i = 0; i < 7; i++) await Promise.resolve();
}

it('shows an incomplete read without fabricating a row, repeating mint, or showing a retry/navigation CTA', async () => {
  const s = panelFixture();
  s.render();
  s.mint();
  s.render();
  s.body.resolve(null);
  await flush();
  const failed = s.render();
  expect(failed).toContain('stable separate form');
  expect(failed).toContain('role="alert"');
  expect(failed).not.toContain('0 of 5 uses');
  expect(failed).not.toContain('No invite links yet');
  expect(failed).not.toContain('Retry');
  expect(s.recover).toHaveBeenCalledTimes(1);
});

it('leaves older pages unchanged and does not accept a response after a changed authorized snapshot', async () => {
  const later = panelFixture(false);
  later.render(canonical);
  later.mint();
  expect(later.render(canonical)).toContain('0 of 5 uses');
  expect(later.recover).not.toHaveBeenCalled();

  const s = panelFixture();
  s.render();
  s.mint();
  s.render();
  const refused: InviteListRead = { page: null, error: 'New authorization result' };
  expect(s.render(refused)).toContain('New authorization result');
  s.body.resolve(canonical.page);
  await flush();
  expect(s.render(refused)).not.toContain('0 of 5 uses');
});

it('bounds a stale pending read and ignores later completion without discarding the mounted form', async () => {
  vi.useFakeTimers();
  try {
    const s = panelFixture();
    s.render();
    s.mint();
    expect(s.render()).toContain('role="status"');
    await flush();
    expect(s.recover).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10_000);
    const failed = s.render();
    expect(failed).toContain('role="alert"');
    expect(failed).toContain('stable separate form');
    expect(failed).not.toContain('role="status"');
    s.body.resolve(canonical.page);
    await flush();
    expect(s.render()).not.toContain('0 of 5 uses');
    expect(s.recover).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it('drops a completing list result after its mounted route disappears', async () => {
  const s = panelFixture();
  s.render();
  s.mint();
  s.render();
  await flush();
  s.dismiss();
  s.location.search = '?different-cursor';
  s.body.resolve(canonical.page);
  await flush();
  expect(s.render()).not.toContain('0 of 5 uses');
  expect(s.recover).toHaveBeenCalledTimes(1);
});

it('keeps an exact confirmed revoke visible even while the recovered mint snapshot still says active', async () => {
  const s = panelFixture();
  s.render();
  s.mint();
  s.render();
  const list = canonical.page!;
  const other = { ...list.items[0]!, id: '00000000-0000-4000-8000-000000000002', maxUses: 2 };
  s.body.resolve({ ...list, items: [list.items[0]!, other] });
  await flush();
  expect(s.render()).not.toContain('>Revoked<');
  s.acknowledgeRevoke(inviteId);
  const sameSnapshot = s.render();
  expect(sameSnapshot).toContain('>Revoked<');
  expect(sameSnapshot).toContain('>Active<');
  expect(sameSnapshot).toContain('stable separate form');
  expect(sameSnapshot).not.toContain(URL_ONLY_IN_FORM);
  expect(s.recover).toHaveBeenCalledExactlyOnceWith(inviteId);
  expect(list.items[0]!.status).toBe('ACTIVE');
});
