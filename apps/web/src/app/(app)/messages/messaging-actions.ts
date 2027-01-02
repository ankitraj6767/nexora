'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import type {
  ConversationView,
  ForwardResult,
  GroupCreated,
  MessageSent,
  MetaConfig,
  MessageView,
  ReactionState,
} from '@/lib/types';
import type { ActionResult } from '../actions';
import { messageDraftScope } from './new/message-draft-scope';
import { canonicalInboxBefore } from '@/lib/inbox-navigation';
import type { ShareTarget } from '@/app/_post/post-actions';
import { conversationTitle, isIncomingRequest } from '@/lib/conversations';

/**
 * Messaging mutations.
 *
 * Same contract as every other action file here: a result object, never a throw, because an uncaught
 * throw in a Server Action renders Next's error boundary — turning "you can't message this account"
 * into a full-page crash on top of a working inbox.
 *
 * <h2>404 is the only refusal this module has</h2>
 * Every conversation surface resolves the caller's membership first and answers `404
 * CONVERSATION_NOT_FOUND` when they are not a member, never `403`. That is deliberate: confirming a
 * conversation exists but is not yours reveals who talks to whom. So there is no forbidden branch to
 * write anywhere below, and a client that renders one is describing a state the server cannot
 * produce. The same applies per-message — unsending somebody else's message is a `404`.
 */

function failure(error: unknown, fallback: string): ActionResult {
  if (error instanceof ApiError) {
    return { ok: false, error: error.message, code: error.code };
  }
  return { ok: false, error: fallback };
}

/**
 * Refreshes a conversation and the inbox.
 *
 * Both, always, because almost every mutation changes both surfaces: a sent message moves the
 * conversation to the top of the inbox and changes its preview line, and a read marker clears a badge
 * that the inbox renders. Revalidating only the page the action was called from is how a stale unread
 * count survives sending a message.
 */
function refresh(conversationId?: string) {
  revalidatePath('/messages');
  if (conversationId) {
    revalidatePath(`/messages/${conversationId}`);
  }
}

// ------------------------------------------------------------------ sending

/** Correlation keys are not a promise of idempotency. An unknown write is never automatically replayed. */
export interface MessageSendOptions {
  expectedViewerId: string;
  clientId: string;
  replyToMessageId?: string;
  mediaAssetId?: string;
  mediaAssetIds?: string[];
}

function sendAssetIds(options: MessageSendOptions): string[] {
  return [
    ...new Set([
      ...(options.mediaAssetId ? [options.mediaAssetId] : []),
      ...(options.mediaAssetIds ?? []),
    ]),
  ];
}
function validSend(conversationId: string, body: string, options: MessageSendOptions): boolean {
  return (
    isMessageUuid(conversationId) &&
    typeof body === 'string' &&
    !!options &&
    isMessageUuid(options.clientId) &&
    isMessageUuid(options.expectedViewerId) &&
    (options.replyToMessageId === undefined || isMessageUuid(options.replyToMessageId)) &&
    (options.mediaAssetId === undefined || isMessageUuid(options.mediaAssetId)) &&
    (options.mediaAssetIds === undefined ||
      (Array.isArray(options.mediaAssetIds) && options.mediaAssetIds.every(isMessageUuid))) &&
    (body.trim() !== '' || sendAssetIds(options).length > 0)
  );
}
function exactSentMessage(
  message: MessageView | undefined,
  conversationId: string,
  body: string,
  options: MessageSendOptions,
): boolean {
  const assets = sendAssetIds(options);
  return (
    !!message &&
    isMessageUuid(message.id) &&
    message.conversationId === conversationId &&
    message.senderId === options.expectedViewerId &&
    message.clientId === options.clientId &&
    (message.body ?? '') === body.trim() &&
    (message.replyToMessageId ?? null) === (options.replyToMessageId ?? null) &&
    message.deletedForEveryone === false &&
    message.editedFlag === false &&
    Array.isArray(message.media) &&
    message.media.length === assets.length &&
    message.media.every((media, index) => media?.id === assets[index])
  );
}

/** Only an exact own message receipt confirms send. Never disclose delivery/request status. */
export async function sendMessage(
  conversationId: string,
  body: string,
  options: MessageSendOptions,
): Promise<ActionResult & { message?: MessageView }> {
  if (!validSend(conversationId, body, options)) return { ok: false, code: 'VALIDATION_FAILED' };
  const scopeError = await requireMessageViewer(options.expectedViewerId);
  if (scopeError) return scopeError;
  return sendExactMessage(conversationId, body, options);
}

/** Fresh public deployment capability. Never trust cached or client-supplied enablement. */
async function freshKeyedReplay(): Promise<boolean> {
  try {
    const config = await api<MetaConfig>('/api/v1/meta/config', {
      anonymous: true,
      cache: 'no-store',
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
    return config?.capabilities?.keyedMessageReplay === true;
  } catch {
    return false;
  }
}
export async function readKeyedMessageReplay(expectedViewerId: string): Promise<boolean> {
  const scopeError = await requireMessageViewer(expectedViewerId);
  return !scopeError && (await freshKeyedReplay());
}
/** Only an explicit immutable same-key retry can reach POST after fresh deployment opt-in. */
export async function retryKeyedMessage(
  conversationId: string,
  body: string,
  options: MessageSendOptions,
): Promise<ActionResult & { message?: MessageView }> {
  if (!validSend(conversationId, body, options)) return { ok: false, code: 'VALIDATION_FAILED' };
  const scopeError = await requireMessageViewer(options.expectedViewerId);
  if (scopeError) return scopeError;
  if (!(await freshKeyedReplay())) return { ok: false, code: 'MESSAGE_REPLAY_UNAVAILABLE' };
  return sendExactMessage(conversationId, body, options, true);
}

async function sendExactMessage(
  conversationId: string,
  body: string,
  options: MessageSendOptions,
  replay = false,
): Promise<ActionResult & { message?: MessageView }> {
  const trimmed = body.trim();
  const assets = sendAssetIds(options);
  try {
    const sent = await api<MessageSent>(`/api/v1/conversations/${conversationId}/messages`, {
      method: 'POST',
      body: {
        ...(trimmed !== '' ? { body: trimmed } : {}),
        ...(options.mediaAssetId && !options.mediaAssetIds
          ? { mediaAssetId: options.mediaAssetId }
          : assets.length > 0
            ? { mediaAssetIds: assets }
            : {}),
        ...(options.replyToMessageId ? { replyToMessageId: options.replyToMessageId } : {}),
        clientId: options.clientId,
      },
      expectedStatus: 201,
      noRetry: true,
      rejectRedirect: true,
    });
    if (!exactSentMessage(sent?.message, conversationId, trimmed, options))
      return MESSAGE_WRITE_UNCONFIRMED;
    refresh(conversationId);
    return { ok: true, message: sent.message };
  } catch (error) {
    if (replay && error instanceof ApiError && error.status === 409)
      return { ok: false, code: 'MESSAGE_REPLAY_CONFLICT' };
    return messageWriteFailure(error, 'We could not confirm that message.');
  }
}

/** Read-only confirmation for a lost response. Missing from the bounded history is not proof of failure. */
export async function checkSentMessage(
  conversationId: string,
  body: string,
  options: MessageSendOptions,
): Promise<ActionResult & { message?: MessageView }> {
  if (!validSend(conversationId, body, options)) return { ok: false, code: 'VALIDATION_FAILED' };
  const scopeError = await requireMessageViewer(options.expectedViewerId);
  if (scopeError) return scopeError;
  try {
    const messages = await api<MessageView[]>(
      `/api/v1/conversations/${conversationId}/messages?limit=50`,
      { expectedStatus: 200, rejectRedirect: true },
    );
    if (!Array.isArray(messages)) return MESSAGE_WRITE_UNCONFIRMED;
    const matched = messages.filter((m) => m?.clientId === options.clientId);
    if (matched.length !== 1 || !exactSentMessage(matched[0], conversationId, body, options))
      return MESSAGE_WRITE_UNCONFIRMED;
    return { ok: true, message: matched[0] };
  } catch {
    return MESSAGE_WRITE_UNCONFIRMED;
  }
}

const MESSAGE_WRITE_UNCONFIRMED = { ok: false, code: 'MESSAGE_WRITE_UNCONFIRMED' } as const;

function messageWriteFailure(error: unknown, fallback: string): ActionResult {
  return error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 409
    ? failure(error, fallback)
    : MESSAGE_WRITE_UNCONFIRMED;
}

async function requireMessageViewer(expectedViewerId: string): Promise<ActionResult | null> {
  const scope = await messageDraftScope(expectedViewerId);
  return scope === 'current'
    ? null
    : {
        ok: false,
        code: scope === 'changed' ? 'DRAFT_SCOPE_CHANGED' : 'DRAFT_SCOPE_UNAVAILABLE',
      };
}

/** Only this rendered viewer's eligible destinations; never replace an old viewer's list with another account's. */
export async function forwardTargets(
  conversationId: string,
  expectedViewerId: string,
): Promise<ActionResult & { targets?: ShareTarget[] }> {
  if (!isMessageUuid(conversationId)) return { ok: false, code: 'VALIDATION_FAILED' };
  const scopeError = await requireMessageViewer(expectedViewerId);
  if (scopeError) return scopeError;
  try {
    const conversations = await api<ConversationView[]>('/api/v1/conversations?limit=20', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    if (!Array.isArray(conversations)) return { ok: false, code: 'DRAFT_SCOPE_UNAVAILABLE' };
    return {
      ok: true,
      targets: conversations
        .filter((c) => isMessageUuid(c.id) && c.id !== conversationId && !isIncomingRequest(c))
        .map((c) => ({ id: c.id, title: conversationTitle(c, expectedViewerId) })),
    };
  } catch (error) {
    return failure(error, 'We could not load your conversations.');
  }
}

/** Forward acknowledges exactly one outcome per selected destination. Never disclose delivery or requests. */
export async function forwardMessage(
  conversationId: string,
  messageId: string,
  targetConversationIds: string[],
  expectedViewerId: string,
): Promise<ActionResult & { outcomes?: { conversationId: string; sent: boolean }[] }> {
  if (
    !isMessageUuid(conversationId) ||
    !isMessageUuid(messageId) ||
    !Array.isArray(targetConversationIds) ||
    !targetConversationIds.every(isMessageUuid)
  ) {
    return { ok: false, code: 'VALIDATION_FAILED' };
  }
  const targets = [...new Set(targetConversationIds)].filter((id) => id !== conversationId);
  if (targets.length === 0 || targets.length > 5) {
    return { ok: false, error: 'Choose up to five other conversations.' };
  }
  const scopeError = await requireMessageViewer(expectedViewerId);
  if (scopeError) return scopeError;
  try {
    const result = await api<ForwardResult>(
      `/api/v1/conversations/${conversationId}/messages/${messageId}/forward`,
      {
        method: 'POST',
        body: { conversationIds: targets },
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
      },
    );
    if (!Array.isArray(result?.items) || result.items.length !== targets.length)
      return MESSAGE_WRITE_UNCONFIRMED;
    const outcomes = new Map<string, boolean>();
    for (const item of result.items) {
      if (
        !item ||
        !targets.includes(item.conversationId) ||
        outcomes.has(item.conversationId) ||
        typeof item.sent !== 'boolean'
      )
        return MESSAGE_WRITE_UNCONFIRMED;
      if (
        item.sent &&
        (!isMessageUuid(item.message?.id) ||
          item.message?.conversationId !== item.conversationId ||
          item.message?.senderId !== expectedViewerId ||
          item.message?.deletedForEveryone !== false)
      )
        return MESSAGE_WRITE_UNCONFIRMED;
      if (!item.sent && item.message != null) return MESSAGE_WRITE_UNCONFIRMED;
      outcomes.set(item.conversationId, item.sent);
    }
    revalidatePath('/messages');
    for (const [target, sent] of outcomes) {
      if (sent) revalidatePath(`/messages/${target}`);
    }
    return {
      ok: true,
      outcomes: targets.map((conversationId) => ({
        conversationId,
        sent: outcomes.get(conversationId) === true,
      })),
    };
  } catch (error) {
    return messageWriteFailure(error, 'We could not confirm that forward.');
  }
}

/** Edit confirms the same own message, exact text and backend edit marker; route reads reconcile the bubble. */
export async function editMessage(
  conversationId: string,
  messageId: string,
  body: string,
  expectedViewerId: string,
): Promise<ActionResult> {
  if (!isMessageUuid(conversationId) || !isMessageUuid(messageId) || typeof body !== 'string') {
    return { ok: false, code: 'VALIDATION_FAILED' };
  }
  const trimmed = body.trim();
  if (trimmed === '') {
    return { ok: false, error: 'An edited message cannot be empty. Unsend it instead.' };
  }
  const scopeError = await requireMessageViewer(expectedViewerId);
  if (scopeError) return scopeError;
  try {
    const message = await api<MessageView>(
      `/api/v1/conversations/${conversationId}/messages/${messageId}`,
      {
        method: 'PATCH',
        body: { body: trimmed },
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
      },
    );
    if (
      message?.id !== messageId ||
      message.conversationId !== conversationId ||
      message.senderId !== expectedViewerId ||
      message.body !== trimmed ||
      message.editedFlag !== true ||
      message.deletedForEveryone !== false
    )
      return MESSAGE_WRITE_UNCONFIRMED;
    refresh(conversationId);
    return { ok: true };
  } catch (error) {
    return messageWriteFailure(error, 'We could not confirm that edit.');
  }
}

/** Sender-only tombstone: confirmation is the server's exact 204, not generic success. */
export async function unsendMessage(
  conversationId: string,
  messageId: string,
  expectedViewerId: string,
): Promise<ActionResult> {
  if (!isMessageUuid(conversationId) || !isMessageUuid(messageId))
    return { ok: false, code: 'VALIDATION_FAILED' };
  const scopeError = await requireMessageViewer(expectedViewerId);
  if (scopeError) return scopeError;
  try {
    await api<void>(`/api/v1/conversations/${conversationId}/messages/${messageId}`, {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    refresh(conversationId);
    return { ok: true };
  } catch (error) {
    return messageWriteFailure(error, 'We could not confirm that unsend.');
  }
}

/** Durable hide affects the current member only; the other participant's copy remains unchanged. */
export async function hideMessage(
  conversationId: string,
  messageId: string,
  expectedViewerId: string,
): Promise<ActionResult> {
  if (!isMessageUuid(conversationId) || !isMessageUuid(messageId))
    return { ok: false, code: 'VALIDATION_FAILED' };
  const scopeError = await requireMessageViewer(expectedViewerId);
  if (scopeError) return scopeError;
  try {
    await api<void>(`/api/v1/conversations/${conversationId}/messages/${messageId}/hide`, {
      method: 'POST',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    refresh(conversationId);
    return { ok: true };
  } catch (error) {
    return messageWriteFailure(error, 'We could not confirm that hide.');
  }
}

// ------------------------------------------------------------------ receipts and typing

/**
 * Marks the conversation read through a message.
 *
 * `receiptsWritten` is deliberately ignored. It is zero when the caller has read receipts switched
 * off, but the call still advanced their own unread marker — the setting governs what other people
 * learn, not whether you can clear your own badge. So there is nothing to tell the user about the
 * zero, and reporting it as a partial failure would be wrong.
 */
export async function markRead(
  conversationId: string,
  throughMessageId: string,
  expectedViewerId: string,
): Promise<ActionResult> {
  if (!isMessageUuid(conversationId) || !isMessageUuid(throughMessageId))
    return { ok: false, code: 'VALIDATION_FAILED' };
  const scope = await requireMessageViewer(expectedViewerId);
  if (scope) return scope;
  try {
    const receipt = await api<{ receiptsWritten: number }>(
      `/api/v1/conversations/${conversationId}/read`,
      {
        method: 'POST',
        body: { throughMessageId },
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
      },
    );
    if (!Number.isSafeInteger(receipt?.receiptsWritten) || receipt.receiptsWritten < 0)
      return MESSAGE_WRITE_UNCONFIRMED;
    // This automatic marker must not produce a competing Flight refresh or replace a signed history link.
    // The inbox reads the authoritative unread marker on its next no-store navigation.
    return { ok: true };
  } catch (error) {
    return messageWriteFailure(error, 'We could not mark that as read.');
  }
}

/**
 * Signals that the caller is typing.
 *
 * A no-op server-side when the caller has typing indicators off — nothing is written, rather than
 * written and filtered later. Failures are swallowed rather than surfaced: a typing indicator that
 * did not send is not worth an error message, and there is no user-visible remedy.
 */
export async function startTyping(conversationId: string): Promise<void> {
  try {
    await api<void>(`/api/v1/conversations/${conversationId}/typing`, { method: 'POST' });
  } catch {
    // Intentionally ignored. See above.
  }
}

// ------------------------------------------------------------------ opening conversations

/**
 * Opens the direct conversation with somebody, then navigates to it.
 *
 * Idempotent server-side and returns `200` rather than `201`, because the conversation usually already
 * exists — the unique key is the ordered pair. That property is what stops two rapid taps from
 * splitting one history into two, so this action does not need its own guard against double
 * submission.
 *
 * `redirect` throws by design in Next, so it is called after the try/catch rather than inside it —
 * inside, the catch would swallow the redirect signal and report a failure for a call that succeeded.
 */
export async function openDirect(userId: string, expectedViewerId?: string): Promise<ActionResult> {
  if (expectedViewerId !== undefined) {
    const scope = await messageDraftScope(expectedViewerId);
    if (scope !== 'current')
      return {
        ok: false,
        code: scope === 'changed' ? 'DRAFT_SCOPE_CHANGED' : 'DRAFT_SCOPE_UNAVAILABLE',
      };
  }
  let conversationId: string;
  try {
    const conversation = await api<ConversationView>('/api/v1/conversations/direct', {
      method: 'POST',
      body: { userId },
    });
    conversationId = conversation.id;
  } catch (error) {
    return failure(error, 'We could not open that conversation.');
  }

  revalidatePath('/messages');
  redirect(`/messages/${conversationId}`);
}

/**
 * Creates a group and navigates to it.
 *
 * `omittedMembers` is carried through as a count so the next screen can be honest that not everybody
 * was added. It is never a list — naming the accounts that refused would report their privacy setting
 * back to the person it was set against — so the message this produces says how many, not who.
 */
export async function createGroup(
  title: string,
  memberIds: string[],
  expectedViewerId: string,
): Promise<ActionResult & { conversationId?: string; omittedMembers?: number }> {
  const trimmed = title.trim();
  if (trimmed === '') {
    return { ok: false, error: 'Give the group a name.' };
  }
  if (memberIds.length === 0 || memberIds.some((id) => !MESSAGE_UUID.test(id))) {
    return { ok: false, error: 'Choose at least one person to add.' };
  }

  const scope = await messageDraftScope(expectedViewerId);
  if (scope !== 'current')
    return {
      ok: false,
      code: scope === 'changed' ? 'DRAFT_SCOPE_CHANGED' : 'DRAFT_SCOPE_UNAVAILABLE',
    };
  const unconfirmed = { ok: false, code: 'GROUP_CREATION_UNCONFIRMED' } as const;
  try {
    const created = await api<GroupCreated>('/api/v1/conversations/group', {
      method: 'POST',
      body: { title: trimmed, memberIds },
      expectedStatus: 201,
      noRetry: true,
      rejectRedirect: true,
    });
    const conversation = created?.conversation;
    if (
      typeof conversation?.id !== 'string' ||
      !MESSAGE_UUID.test(conversation.id) ||
      conversation.type !== 'GROUP' ||
      conversation.title !== trimmed ||
      conversation.ownRole !== 'ADMIN' ||
      !Number.isSafeInteger(created.omittedMembers) ||
      created.omittedMembers < 0 ||
      created.omittedMembers >= new Set(memberIds).size
    ) {
      return unconfirmed;
    }
    // Return only the owned conversation and count; never identify omitted members.
    return { ok: true, conversationId: conversation.id, omittedMembers: created.omittedMembers };
  } catch (error) {
    return error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408
      ? failure(error, 'We could not create that group.')
      : unconfirmed;
  }
}

// ------------------------------------------------------------------ group management

const GROUP_MUTATION_UNCONFIRMED = { ok: false, code: 'GROUP_MUTATION_UNCONFIRMED' } as const;
function isMessageUuid(value: unknown): value is string {
  return typeof value === 'string' && MESSAGE_UUID.test(value);
}
function groupMutationFailure(error: unknown, fallback: string): ActionResult {
  return error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408
    ? failure(error, fallback)
    : GROUP_MUTATION_UNCONFIRMED;
}
function ownGroupReceipt(value: ConversationView | undefined, conversationId: string): boolean {
  return (
    typeof value?.id === 'string' &&
    value.id.toLowerCase() === conversationId.toLowerCase() &&
    value.type === 'GROUP' &&
    value.ownRole === 'ADMIN'
  );
}

export async function addMembers(
  conversationId: string,
  memberIds: string[],
): Promise<ActionResult & { omittedMembers?: number }> {
  if (
    !isMessageUuid(conversationId) ||
    !Array.isArray(memberIds) ||
    memberIds.length === 0 ||
    memberIds.some((id) => !isMessageUuid(id)) ||
    new Set(memberIds.map((id) => id.toLowerCase())).size !== memberIds.length
  ) {
    return { ok: false, error: 'Choose valid people to add to this group.' };
  }

  try {
    const result = await api<GroupCreated>(`/api/v1/conversations/${conversationId}/members`, {
      method: 'POST',
      body: { memberIds },
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    });
    if (
      !ownGroupReceipt(result?.conversation, conversationId) ||
      !Number.isSafeInteger(result.omittedMembers) ||
      result.omittedMembers < 0 ||
      result.omittedMembers > memberIds.length
    ) {
      return GROUP_MUTATION_UNCONFIRMED;
    }
    // The authorized omission count is the only result exposed. Do not identify omitted people
    // or rely on a revalidated Flight tree after an acknowledged member write.
    return { ok: true, omittedMembers: result.omittedMembers };
  } catch (error) {
    return groupMutationFailure(error, 'We could not add anybody to that group.');
  }
}

/** Removes a member. Admins only, and never another admin. */
export async function removeMember(
  conversationId: string,
  memberId: string,
): Promise<ActionResult> {
  if (!isMessageUuid(conversationId) || !isMessageUuid(memberId)) return { ok: false };
  try {
    await api<void>(`/api/v1/conversations/${conversationId}/members/${memberId}`, {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    return { ok: true };
  } catch (error) {
    return groupMutationFailure(error, 'We could not remove that member.');
  }
}

/** Promotes a member to admin. There is no demote: the server does not offer one. */
export async function promoteMember(
  conversationId: string,
  memberId: string,
): Promise<ActionResult> {
  if (!isMessageUuid(conversationId) || !isMessageUuid(memberId)) return { ok: false };
  try {
    await api<void>(`/api/v1/conversations/${conversationId}/members/${memberId}/promote`, {
      method: 'POST',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    return { ok: true };
  } catch (error) {
    return groupMutationFailure(error, 'We could not promote that member.');
  }
}

export async function renameConversation(
  conversationId: string,
  title: string,
): Promise<ActionResult> {
  const trimmed = typeof title === 'string' ? title.trim() : '';
  if (!isMessageUuid(conversationId) || trimmed === '' || trimmed.length > 120) {
    return { ok: false, error: 'A group needs a valid name.' };
  }
  try {
    const result = await api<ConversationView>(`/api/v1/conversations/${conversationId}`, {
      method: 'PATCH',
      body: { title: trimmed },
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    });
    if (!ownGroupReceipt(result, conversationId) || result.title !== trimmed) {
      return GROUP_MUTATION_UNCONFIRMED;
    }
    return { ok: true };
  } catch (error) {
    return groupMutationFailure(error, 'We could not rename that group.');
  }
}

/** Exact confirmed leave/remove from inbox. The caller opens a fresh inbox only after 204. */
export async function leaveConversation(conversationId: string): Promise<ActionResult> {
  if (!isMessageUuid(conversationId)) return { ok: false };
  try {
    await api<void>(`/api/v1/conversations/${conversationId}/leave`, {
      method: 'POST',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    return { ok: true };
  } catch (error) {
    return groupMutationFailure(error, 'We could not leave that conversation.');
  }
}

// ------------------------------------------------------------------ per-member settings

export type ConversationMuteDuration = 'HOUR' | 'DAY' | 'WEEK';
export type ConversationNotificationLevel = 'ALL' | 'MENTIONS' | 'NONE';
const MUTE_DURATION_MS: Record<ConversationMuteDuration, number> = {
  HOUR: 3600000,
  DAY: 86400000,
  WEEK: 604800000,
};
const SETTING_UNCONFIRMED = { ok: false, code: 'CONVERSATION_SETTING_UNCONFIRMED' } as const;

function sameConversation(value: ConversationView | undefined, id: string): boolean {
  return isMessageUuid(value?.id) && value.id.toLowerCase() === id.toLowerCase();
}
function sameInstant(value: unknown, expected: string): boolean {
  const canonical = canonicalInboxBefore(value);
  if (!canonical) return false;
  const exactKey = (instant: string) =>
    instant.replace(
      /(?:\.(\d+))?Z$/,
      (_match, fraction: string | undefined) => '.' + (fraction ?? '').padEnd(9, '0') + 'Z',
    );
  return exactKey(canonical) === exactKey(expected);
}
function ownMuteProjection(
  conversation: ConversationView,
): { muted: boolean; mutedUntil: string | null } | null {
  if (
    conversation.muted === false &&
    (conversation.mutedUntil === undefined || conversation.mutedUntil === null)
  ) {
    return { muted: false, mutedUntil: null };
  }
  const until = canonicalInboxBefore(conversation.mutedUntil);
  return conversation.muted === true && until ? { muted: true, mutedUntil: until } : null;
}
function isNotificationLevel(value: unknown): value is ConversationNotificationLevel {
  return value === 'ALL' || value === 'MENTIONS' || value === 'NONE';
}
function settingFailure(error: unknown, fallback: string): ActionResult {
  return error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 409
    ? failure(error, fallback)
    : SETTING_UNCONFIRMED;
}

/** Only the current participant's confirmed finite mute is returned. The server's Clock is
 * authoritative on whether it is active; the client never calls a hard-coded date indefinite. */
export async function setMuted(
  conversationId: string,
  duration: ConversationMuteDuration | null,
  expectedViewerId: string,
): Promise<ActionResult & { muted?: boolean; mutedUntil?: string | null }> {
  if (
    !isMessageUuid(conversationId) ||
    (duration !== null &&
      (typeof duration !== 'string' || !Object.hasOwn(MUTE_DURATION_MS, duration)))
  )
    return { ok: false };
  const scope = await messageDraftScope(expectedViewerId);
  if (scope !== 'current')
    return {
      ok: false,
      code: scope === 'changed' ? 'DRAFT_SCOPE_CHANGED' : 'DRAFT_SCOPE_UNAVAILABLE',
    };
  const until =
    duration === null ? null : new Date(Date.now() + MUTE_DURATION_MS[duration]).toISOString();
  try {
    const result = await api<ConversationView>(`/api/v1/conversations/${conversationId}/mute`, {
      method: 'PATCH',
      body: { until },
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    });
    if (!sameConversation(result, conversationId)) return SETTING_UNCONFIRMED;
    const projection = ownMuteProjection(result);
    if (
      !projection ||
      (until === null
        ? projection.muted
        : !projection.muted || !sameInstant(projection.mutedUntil, until))
    ) {
      return SETTING_UNCONFIRMED;
    }
    return { ok: true, ...projection };
  } catch (error) {
    return settingFailure(error, 'We could not change the mute setting.');
  }
}

export async function setNotificationLevel(
  conversationId: string,
  level: ConversationNotificationLevel,
  expectedViewerId: string,
): Promise<ActionResult & { notificationLevel?: ConversationNotificationLevel }> {
  if (!isMessageUuid(conversationId) || !isNotificationLevel(level)) return { ok: false };
  const scope = await messageDraftScope(expectedViewerId);
  if (scope !== 'current')
    return {
      ok: false,
      code: scope === 'changed' ? 'DRAFT_SCOPE_CHANGED' : 'DRAFT_SCOPE_UNAVAILABLE',
    };
  try {
    const result = await api<ConversationView>(
      `/api/v1/conversations/${conversationId}/notification-level`,
      {
        method: 'PATCH',
        body: { level },
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
      },
    );
    if (!sameConversation(result, conversationId) || result.notificationLevel !== level)
      return SETTING_UNCONFIRMED;
    return { ok: true, notificationLevel: level };
  } catch (error) {
    return settingFailure(error, 'We could not change the notification setting.');
  }
}

/** Read-only current-clock reconciliation at a finite mute's boundary, never a repeat PATCH. */
export async function readConversationSettings(
  conversationId: string,
  expectedViewerId: string,
): Promise<ActionResult & { muted?: boolean; mutedUntil?: string | null }> {
  if (!isMessageUuid(conversationId)) return { ok: false };
  const scope = await messageDraftScope(expectedViewerId);
  if (scope !== 'current')
    return {
      ok: false,
      code: scope === 'changed' ? 'DRAFT_SCOPE_CHANGED' : 'DRAFT_SCOPE_UNAVAILABLE',
    };
  try {
    const result = await api<ConversationView>(`/api/v1/conversations/${conversationId}`, {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    if (!sameConversation(result, conversationId)) return SETTING_UNCONFIRMED;
    const projection = ownMuteProjection(result);
    return projection ? { ok: true, ...projection } : SETTING_UNCONFIRMED;
  } catch (error) {
    return settingFailure(error, 'We could not read the mute setting.');
  }
}

// ------------------------------------------------------------------ message requests

const MESSAGE_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Return only an exact native acceptance receipt. Personalised reads are no-store; the caller
 * opens a new document so a streamed route refresh cannot consume the navigation.
 */
export async function acceptMessageRequest(
  requestId: string,
  expectedConversationId: string,
): Promise<ActionResult & { conversationId?: string }> {
  const unconfirmed = { ok: false, code: 'ACCEPTANCE_UNCONFIRMED' } as const;
  if (
    typeof requestId !== 'string' ||
    !MESSAGE_UUID.test(requestId) ||
    typeof expectedConversationId !== 'string' ||
    !MESSAGE_UUID.test(expectedConversationId)
  ) {
    return unconfirmed;
  }

  let conversation: ConversationView | undefined;
  try {
    conversation = await api<ConversationView>(`/api/v1/message-requests/${requestId}/accept`, {
      method: 'POST',
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    });
  } catch (error) {
    // An opposite terminal decision is a real 409, not this caller's successful acceptance.
    // Recheck the owned tray, just as for an unconfirmed transport. Never repeat a stale decision.
    return error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408 &&
      error.status !== 409
      ? failure(error, 'We could not accept that request.')
      : unconfirmed;
  }

  if (
    conversation?.id !== expectedConversationId.toLowerCase() ||
    conversation.type !== 'DIRECT' ||
    conversation.request?.requestId !== requestId.toLowerCase() ||
    conversation.request.state !== 'ACCEPTED' ||
    conversation.request.incoming !== true
  ) {
    return unconfirmed;
  }

  return { ok: true, conversationId: conversation.id };
}

/**
 * Declines a first-contact request.
 *
 * Silent and permanent. The requester is told nothing, no notification is raised, and they cannot open
 * the pair again — the uniqueness constraint on the request row is what makes it permanent. Worth
 * knowing when writing the confirmation copy: this is not a "not now".
 */
export async function declineMessageRequest(requestId: string): Promise<ActionResult> {
  const unconfirmed = { ok: false, code: 'DECLINE_UNCONFIRMED' } as const;
  if (typeof requestId !== 'string' || !MESSAGE_UUID.test(requestId)) return unconfirmed;
  try {
    await api<void>(`/api/v1/message-requests/${requestId}/decline`, {
      method: 'POST',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    // A confirmed decline is a receipt only: the client opens a fresh owned tray/document.
    return { ok: true };
  } catch (error) {
    return error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408 &&
      error.status !== 409
      ? failure(error, 'We could not decline that request.')
      : unconfirmed;
  }
}

/** One selected, already visible request: retain the exact native decline receipt and current owner fence. */
export async function declineSelectedMessageRequest(
  requestId: string,
  expectedViewerId: string,
): Promise<ActionResult> {
  if (typeof requestId !== 'string' || !MESSAGE_UUID.test(requestId))
    return { ok: false, code: 'DECLINE_UNCONFIRMED' };
  const scopeError = await requireMessageViewer(expectedViewerId);
  if (scopeError) return scopeError;
  return declineMessageRequest(requestId);
}

/** A target-bound exact reaction receipt; the API remains the authority on configured keys and access. */
async function changeMessageReaction(
  conversationId: string,
  messageId: string,
  expectedViewerId: string,
  reaction: string | null,
): Promise<ActionResult & { count?: number; own?: string | null }> {
  if (
    !isMessageUuid(conversationId) ||
    !isMessageUuid(messageId) ||
    (reaction !== null && (typeof reaction !== 'string' || !/^[A-Z_]{1,24}$/.test(reaction)))
  )
    return { ok: false, code: 'VALIDATION_FAILED' };
  const scopeError = await requireMessageViewer(expectedViewerId);
  if (scopeError) return scopeError;
  try {
    const result = await api<ReactionState>(`/api/v1/reactions/MESSAGE/${messageId}`, {
      method: reaction === null ? 'DELETE' : 'PUT',
      ...(reaction === null ? {} : { body: { reactionType: reaction } }),
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    });
    if (
      !result ||
      !Number.isSafeInteger(result.total) ||
      result.total < 0 ||
      !result.breakdown ||
      typeof result.breakdown !== 'object' ||
      Array.isArray(result.breakdown) ||
      Object.values(result.breakdown).some((n) => !Number.isSafeInteger(n) || n <= 0) ||
      Object.values(result.breakdown).reduce((sum, n) => sum + n, 0) !== result.total ||
      (result.ownReaction ?? null) !== reaction ||
      (reaction !== null &&
        (!Number.isSafeInteger(result.breakdown[reaction]) ||
          (result.breakdown[reaction] ?? 0) < 1))
    )
      return MESSAGE_WRITE_UNCONFIRMED;
    return { ok: true, count: result.total, own: reaction };
  } catch (error) {
    return messageWriteFailure(error, 'We could not confirm that reaction.');
  }
}
export async function reactToMessage(
  conversationId: string,
  messageId: string,
  reactionType: string,
  expectedViewerId: string,
): Promise<ActionResult & { count?: number; own?: string | null }> {
  if (typeof reactionType !== 'string') return { ok: false, code: 'VALIDATION_FAILED' };
  return changeMessageReaction(conversationId, messageId, expectedViewerId, reactionType);
}
export async function unreactToMessage(
  conversationId: string,
  messageId: string,
  expectedViewerId: string,
): Promise<ActionResult & { count?: number; own?: string | null }> {
  return changeMessageReaction(conversationId, messageId, expectedViewerId, null);
}
