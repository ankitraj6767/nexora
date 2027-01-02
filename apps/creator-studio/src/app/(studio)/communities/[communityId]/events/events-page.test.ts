import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { CommunityEventsRead } from './events-read';
type Page = typeof import('./page').default;
const id = '00000000-0000-4000-8000-000000000002';
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  fileName: 'page.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
async function render(result: CommunityEventsRead) {
  const read = vi.fn().mockResolvedValue(result),
    links: { href: string; prefetch?: boolean }[] = [];
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({
        href,
        children,
        prefetch,
      }: {
        href: string;
        children: ReactNode;
        prefetch?: boolean;
      }) => {
        links.push({ href, prefetch });
        return createElement('a', { href }, children);
      },
    },
    'next/navigation': {
      notFound: () => {
        throw Error('NOT_FOUND');
      },
    },
    '@/components/ui': {
      PageHeader: ({
        title,
        description,
        action,
      }: {
        title: string;
        description?: string;
        action?: ReactNode;
      }) => createElement(Fragment, null, createElement('h1', null, title), description, action),
      AccessNotice: ({ what }: { what: string }) => createElement('p', null, 'Denied: ' + what),
      ErrorNote: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
    },
    '@/lib/format': { exactCount: (n: number) => String(n) },
    './events-read': { readCommunityEvents: read, EVENT_LIMIT: 50 },
  };
  const out = {} as { default: Page };
  const load = compileFunction(source, ['exports', 'require']) as (
    out: { default: Page },
    dep: (name: string) => unknown,
  ) => void;
  load(out, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return {
    html: renderToStaticMarkup(await out.default({ params: Promise.resolve({ communityId: id }) })),
    read,
    links,
  };
}
it('actual SSR native UTC labels under LA timezone, exact available counts and no detail/host link', async () => {
  const view = await render({
    status: 'ready',
    communityId: id,
    name: 'Synthetic community',
    events: [
      {
        id: '00000000-0000-4000-8000-000000000004',
        title: 'Synthetic event',
        visibility: 'COMMUNITY',
        startsAt: '2027-01-03T00:30:00Z',
        endsAt: '2027-01-03T01:00:00Z',
        goingCount: 0,
        interestedCount: 2,
      },
    ],
  });
  expect(view.read).toHaveBeenCalledExactlyOnceWith(id);
  expect(view.html).toContain('Synthetic event');
  expect(view.html).toContain('03 Jan 2027, 00:30 UTC');
  expect(view.html).toContain('0 going');
  expect(view.html).toContain('2 interested');
  expect(view.html).toContain('not a complete event inventory');
  expect(view.links).toEqual([{ href: '/communities/' + id, prefetch: false }]);
});
it('honest empty and missing/unavailable/denied distinct, no controls', async () => {
  const empty = await render({ status: 'ready', communityId: id, name: 'Fixture', events: [] });
  expect(empty.html).toContain('No upcoming events are visible to you in this list.');
  const denied = await render({ status: 'denied' });
  expect(denied.html).toContain('Denied: community events');
  expect(denied.html).not.toContain('No upcoming events');
  const failed = await render({ status: 'unavailable' });
  expect(failed.html).toContain('could not be confirmed');
  expect(failed.html).not.toContain('No upcoming events');
  expect(failed.links).toContainEqual({ href: '/communities/' + id + '/events', prefetch: false });
  await expect(render({ status: 'missing' })).rejects.toThrow('NOT_FOUND');
});

it('native visually blank titles have display-only Event fallback without modifying the receipt', async () => {
  const event = {
    id: '00000000-0000-4000-8000-000000000004',
    title: '\u2000\u3000',
    visibility: 'COMMUNITY' as const,
    startsAt: '2027-01-03T00:30:00Z',
    endsAt: null,
    goingCount: 0,
    interestedCount: 0,
  };
  const view = await render({ status: 'ready', communityId: id, name: 'Fixture', events: [event] });
  expect(view.html).toContain('>Event</h2>');
  expect(event.title).toBe('\u2000\u3000');
});
