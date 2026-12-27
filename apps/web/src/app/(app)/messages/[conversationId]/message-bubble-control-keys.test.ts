import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it } from 'vitest';
import type { MessageView } from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { collapsesAsBlocked } from '@/lib/blocked-messages';
import { ownMessageState } from './message-send-state';
import { renderToStaticMarkup } from 'react-dom/server';

const MessageReactions = () => null;
const MessageActions = () => null;
const inert = () => null;
const deps: Record<string, unknown> = {
  'react/jsx-runtime': { jsx, jsxs, Fragment },
  'next/link': {
    default: ({ children, ...rest }: { children: ReactNode }) => createElement('a', rest, children),
  },
  '@/lib/format': { absoluteTime, relativeTime },
  './MessageActions': { MessageActions },
  './MessageReactions': { MessageReactions },
  '@/i18n/server': {
    getT: () => Promise.resolve((key: string) => key),
    getFormatLocale: () => Promise.resolve('en-US'),
  },
  './MessageMedia': { MessageMedia: inert },
  './BlockedMessageGate': { BlockedMessageGate: inert },
  '@/lib/blocked-messages': { collapsesAsBlocked },
  './message-send-state': { ownMessageState },
};
type Bubble = typeof import('./MessageBubble').MessageBubble;
const { outputText } = ts.transpileModule(
  readFileSync(new URL('./MessageBubble.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'MessageBubble.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);
const compiled = {} as { MessageBubble: Bubble };
const load = compileFunction(outputText, ['exports', 'require']) as (
  exports: typeof compiled,
  require: (specifier: string) => unknown,
) => void;
load(compiled, (specifier: string) => {
  if (!(specifier in deps)) throw new Error('unexpected synthetic dependency');
  return deps[specifier];
});
const MessageBubble = compiled.MessageBubble;
const message = {
  id: '11111111-1111-4111-8111-111111111111',
  conversationId: '22222222-2222-4222-8222-222222222222',
  senderId: '33333333-3333-4333-8333-333333333333',
  kind: 'TEXT',
  body: 'synthetic message',
  media: [],
  reactionCount: 0,
  readBy: [],
  editedFlag: false,
  deletedForEveryone: false,
  pendingReview: false,
  sentAt: '2026-11-01T00:00:00Z',
} satisfies MessageView;
function controls(node: ReactNode): ReactElement[] {
  if (!isValidElement<{ children?: ReactNode }>(node)) return [];
  const children: ReactNode[] = Array.isArray(node.props.children)
    ? (node.props.children as ReactNode[])
    : [node.props.children];
  const siblings = children.filter((child): child is ReactElement => isValidElement(child));
  if (
    siblings.some((child) => child.type === MessageReactions) &&
    siblings.some((child) => child.type === MessageActions)
  ) {
    return siblings.filter(
      (child) => child.type === MessageReactions || child.type === MessageActions,
    );
  }
  return siblings.flatMap(controls);
}
async function keys(viewerId: string, overrides: Partial<MessageView> = {}) {
  const bubble = await MessageBubble({
    message: { ...message, ...overrides },
    viewerId,
    isGroup: false,
    showSender: false,
    canModerate: false,
  });
  return controls(bubble).map((control) => control.key);
}
it('reaction and message-action controls are distinct siblings with stable unique React keys', async () => {
  const original = await keys('33333333-3333-4333-8333-333333333333');
  expect(original).toEqual([
    'reaction:33333333-3333-4333-8333-333333333333:11111111-1111-4111-8111-111111111111',
    'actions:33333333-3333-4333-8333-333333333333:11111111-1111-4111-8111-111111111111',
  ]);
  expect(new Set(original).size).toBe(2);
  // Read receipt, edited body and reaction-count Flight updates must reconcile, not duplicate sibling widgets.
  expect(
    await keys('33333333-3333-4333-8333-333333333333', {
      reactionCount: 2,
      ownReaction: 'LIKE',
      editedFlag: true,
      readBy: ['44444444-4444-4444-8444-444444444444'],
    }),
  ).toEqual(original);
});
it('viewer switch or different message retires both controls without sharing their keys', async () => {
  const original = await keys('33333333-3333-4333-8333-333333333333');
  const next = await keys('44444444-4444-4444-8444-444444444444');
  expect(next).toEqual([
    'reaction:44444444-4444-4444-8444-444444444444:11111111-1111-4111-8111-111111111111',
    'actions:44444444-4444-4444-8444-444444444444:11111111-1111-4111-8111-111111111111',
  ]);
  expect(next.every((key) => !original.includes(key))).toBe(true);
  expect(
    await keys('33333333-3333-4333-8333-333333333333', {
      id: '55555555-5555-4555-8555-555555555555',
    }),
  ).toEqual([
    'reaction:33333333-3333-4333-8333-333333333333:55555555-5555-4555-8555-555555555555',
    'actions:33333333-3333-4333-8333-333333333333:55555555-5555-4555-8555-555555555555',
  ]);
});

it('rendered own history distinguishes server accepted and actual authorized read; no status leaks onto the other participant', async () => {
  const base = {
    message,
    viewerId: message.senderId,
    isGroup: false,
    showSender: false,
    canModerate: false,
  };
  const sent = renderToStaticMarkup(await MessageBubble(base));
  expect(sent).toContain('data-message-send-state="sent"');
  expect(sent).toContain('messages.sentStatus');
  expect(sent).toContain('messages.sentStatusHint');
  const read = renderToStaticMarkup(
    await MessageBubble({
      ...base,
      message: { ...message, readBy: ['44444444-4444-4444-8444-444444444444'] },
    }),
  );
  expect(read).toContain('data-message-send-state="read"');
  expect(read).not.toContain('messages.sentStatus');
  const other = renderToStaticMarkup(
    await MessageBubble({ ...base, viewerId: '44444444-4444-4444-8444-444444444444' }),
  );
  expect(other).not.toContain('data-message-send-state');
  expect([sent, read, other].join('')).not.toContain('Delivered');
});
