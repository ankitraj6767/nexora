import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it } from 'vitest';
import type { MessageView } from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { collapsesAsBlocked } from '@/lib/blocked-messages';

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
  id: 'message-id',
  conversationId: 'chat-id',
  senderId: 'author-id',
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
  const original = await keys('author-id');
  expect(original).toEqual(['reaction:author-id:message-id', 'actions:author-id:message-id']);
  expect(new Set(original).size).toBe(2);
  // Read receipt, edited body and reaction-count Flight updates must reconcile, not duplicate sibling widgets.
  expect(
    await keys('author-id', {
      reactionCount: 2,
      ownReaction: 'LIKE',
      editedFlag: true,
      readBy: ['recipient-id'],
    }),
  ).toEqual(original);
});
it('viewer switch or different message retires both controls without sharing their keys', async () => {
  const original = await keys('author-id');
  const next = await keys('recipient-id');
  expect(next).toEqual(['reaction:recipient-id:message-id', 'actions:recipient-id:message-id']);
  expect(next.every((key) => !original.includes(key))).toBe(true);
  expect(await keys('author-id', { id: 'other-message' })).toEqual([
    'reaction:author-id:other-message',
    'actions:author-id:other-message',
  ]);
});
