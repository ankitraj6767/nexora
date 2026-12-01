import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type Dispatch, type SetStateAction } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it } from 'vitest';
import type { CaseNotesRead } from '@/lib/case-notes';
import { shortId, timestamp } from '@/lib/format';

type Component = typeof import('./CaseNotes').CaseNotes;
type Props = Parameters<Component>[0];
type Snapshot = { basis: CaseNotesRead; page: CaseNotesRead } | null;
const blank: CaseNotesRead = {
  status: 'ok',
  data: { items: [], nextCursor: null, totalCount: null },
};
const accepted = 'An authoritative synthetic readback row.';
const row = {
  noteId: 'synthetic',
  authorId: 'synthetic',
  byYou: true,
  kind: 'COMMENT',
  body: accepted,
  createdAt: '2026-12-01T00:00:00.000041Z',
};
const current: CaseNotesRead = {
  status: 'ok',
  data: { items: [row], nextCursor: 'signed-cursor', totalCount: null },
};

function fixture() {
  let snapshot: Snapshot = null;
  let read: ((page: CaseNotesRead) => void) | undefined;
  let request: { cursor?: string } | undefined;
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useState: (): [Snapshot, Dispatch<SetStateAction<Snapshot>>] => [
        snapshot,
        (set) => {
          snapshot = typeof set === 'function' ? set(snapshot) : set;
        },
      ],
    },
    '@/lib/format': { shortId, timestamp },
    '../../Panel': {
      Empty: ({ children }: { children: string }) => createElement('p', null, children),
      CursorPager: ({ nextCursor }: { nextCursor: string }) =>
        createElement('div', null, nextCursor),
      ReadFailure: ({ result }: { result: CaseNotesRead }) =>
        createElement('p', null, result.status),
    },
    './NoteForm': {
      NoteForm: (props: {
        onRead: (page: CaseNotesRead) => void;
        pageRequest?: { cursor?: string };
      }) => {
        read = props.onRead;
        request = props.pageRequest;
        return null;
      },
    },
  };
  const { outputText } = ts.transpileModule(
    readFileSync(new URL('./CaseNotes.tsx', import.meta.url), 'utf8'),
    {
      fileName: 'CaseNotes.tsx',
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    },
  );
  const compiled = {} as { CaseNotes: Component };
  const load = compileFunction(outputText, ['exports', 'require']) as (
    exports: typeof compiled,
    require: (specifier: string) => unknown,
  ) => void;
  load(compiled, (specifier) => {
    if (!(specifier in dependencies)) throw new Error(`Unexpected dependency: ${specifier}`);
    return dependencies[specifier];
  });
  return {
    render: (initialNotes: CaseNotesRead, options?: Partial<Props>) =>
      renderToStaticMarkup(
        createElement(compiled.CaseNotes, { caseId: 'same', initialNotes, ...options }),
      ),
    apply: (notes: CaseNotesRead) => read?.(notes),
    getRead: () => read,
    getRequest: () => request,
  };
}

it('renders the server note, attribution and order in the existing list without another navigation', () => {
  const f = fixture();
  expect(f.render(blank)).toContain('No notes yet.');
  f.apply(current);
  const markup = f.render(blank);
  expect(markup).toContain(
    '<ol class="divide-y divide-border" aria-label="Case notes, oldest first">',
  );
  expect(markup).toContain(accepted);
  expect(markup).toContain('>You</span>');
  expect(markup).toContain('signed-cursor');
  expect(markup).not.toContain('No notes yet.');
  expect(markup).not.toContain('<button');
});

it('drops old note data when a fresh canonical or action read is unavailable and keeps the exact cursor', () => {
  const f = fixture();
  f.render(blank, { notesCursor: 'exact-cursor' });
  expect(f.getRequest()).toEqual({ cursor: 'exact-cursor' });
  const applyOldAction = f.getRead();
  const denied: CaseNotesRead = { status: 'forbidden' };
  expect(f.render(denied)).not.toContain(accepted);
  applyOldAction?.(current);
  expect(f.render(denied)).not.toContain(accepted);
  expect(f.getRequest()).toBeUndefined();
  const g = fixture();
  g.render(current);
  g.apply({ status: 'error', message: 'Unavailable' });
  expect(g.render(current)).not.toContain(accepted);
  expect(g.getRequest()).toBeUndefined();
});
