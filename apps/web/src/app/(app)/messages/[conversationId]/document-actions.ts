'use server';
import { api, ApiError } from '@/lib/api';
import { verifyCurrentPostOwner } from '@/lib/post-owner-scope';
import {
  checkedDocumentConfig,
  documentSelectionAllowed,
  exactDocumentConversation,
  exactDocumentMedia,
  exactDocumentTicket,
  exactSentDocument,
  validDocumentAsset,
  validDocumentAttempt,
  validDocumentScope,
  type DocumentAsset,
  type DocumentAttempt,
  type DocumentScope,
  type DocumentSelection,
  type DocumentStatus,
} from '@/lib/message-document-receipt';
import type {
  ConversationView,
  MediaView,
  MessageSent,
  MessageView,
  MetaConfig,
  UploadTicket,
} from '@/lib/types';
const read = {
  expectedStatus: 200,
  rejectRedirect: true,
  noRetry: true,
  cache: 'no-store',
} as const;
const unknown = { ok: false, unconfirmed: true } as const;
type ReadResult = { ok: true; status: DocumentStatus } | { ok: false; unconfirmed: true };
type SendResult = { ok: true } | { ok: false; unconfirmed?: true; error?: string };
function allowLoopback() {
  try {
    const apiOrigin = new URL(process.env.NEXORA_API_URL ?? 'http://localhost:8080');
    return (
      apiOrigin.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(apiOrigin.hostname)
    );
  } catch {
    return false;
  }
}
async function currentDocumentScope(scope: DocumentScope, write: boolean): Promise<boolean> {
  if (
    !validDocumentScope(scope) ||
    !(await verifyCurrentPostOwner(scope.conversationId, scope.viewerId))
  )
    return false;
  try {
    return exactDocumentConversation(
      await api<ConversationView>(`/api/v1/conversations/${scope.conversationId}`, read),
      scope,
      write,
    );
  } catch {
    return false;
  }
}
async function currentDocumentConfig(selection: DocumentSelection): Promise<boolean> {
  try {
    const meta = await api<MetaConfig>('/api/v1/meta/config', { anonymous: true, ...read });
    const config = checkedDocumentConfig({
      allowedTypes: meta?.attachments?.allowedDocumentTypes,
      maxBytes: meta?.attachments?.maxDocumentBytes,
    });
    return !!config && documentSelectionAllowed(selection, config);
  } catch {
    return false;
  }
}
export async function beginDocumentUpload(
  scope: DocumentScope,
  selection: DocumentSelection,
): Promise<{ ok: true; ticket: UploadTicket } | { ok: false; unconfirmed: true }> {
  if (!(await currentDocumentScope(scope, true)) || !(await currentDocumentConfig(selection)))
    return unknown;
  try {
    const raw = await api<UploadTicket>('/api/v1/media/tickets', {
      method: 'POST',
      body: { contentType: selection.contentType, byteSize: selection.byteSize },
      expectedStatus: 201,
      rejectRedirect: true,
      noRetry: true,
    });
    const ticket = exactDocumentTicket(raw, selection, allowLoopback());
    return ticket ? { ok: true, ticket } : unknown;
  } catch {
    return unknown;
  }
}
async function ownDocumentStatus(asset: DocumentAsset): Promise<DocumentStatus | null> {
  try {
    return exactDocumentMedia(
      await api<MediaView>(`/api/v1/media/${asset.assetId}`, read),
      asset,
      allowLoopback(),
    );
  } catch {
    return null;
  }
}
export async function readDocumentStatus(
  scope: DocumentScope,
  asset: DocumentAsset,
): Promise<ReadResult> {
  if (!validDocumentAsset(asset) || !(await currentDocumentScope(scope, false))) return unknown;
  const status = await ownDocumentStatus(asset);
  return status ? { ok: true, status } : unknown;
}
/** Explicit native completion is idempotent on the same selected asset; no new ticket/reupload. */
export async function completeDocumentUpload(
  scope: DocumentScope,
  asset: DocumentAsset,
): Promise<ReadResult> {
  if (!validDocumentAsset(asset) || !(await currentDocumentScope(scope, true))) return unknown;
  const before = await ownDocumentStatus(asset);
  if (!before) return unknown;
  if (before !== 'PENDING') return { ok: true, status: before };
  try {
    const status = exactDocumentMedia(
      await api<MediaView>(`/api/v1/media/${asset.assetId}/complete`, { method: 'POST', ...read }),
      asset,
      allowLoopback(),
    );
    return status ? { ok: true, status } : unknown;
  } catch {
    return unknown;
  }
}
export async function sendDocumentMessage(
  scope: DocumentScope,
  attempt: DocumentAttempt,
): Promise<SendResult> {
  if (
    !validDocumentAttempt(attempt) ||
    !(await currentDocumentScope(scope, true)) ||
    !(await currentDocumentConfig(attempt)) ||
    (await ownDocumentStatus(attempt)) !== 'READY'
  )
    return { ok: false };
  try {
    const receipt = await api<MessageSent>(
      `/api/v1/conversations/${scope.conversationId}/messages`,
      {
        method: 'POST',
        body: { mediaAssetIds: [attempt.assetId], clientId: attempt.clientId },
        expectedStatus: 201,
        rejectRedirect: true,
        noRetry: true,
      },
    );
    return exactSentDocument(receipt?.message, scope, attempt, allowLoopback())
      ? { ok: true }
      : unknown;
  } catch (error) {
    if (error instanceof ApiError && [400, 422, 429].includes(error.status))
      return { ok: false, error: error.message };
    return unknown;
  }
}
/** A bounded authorized review is not an absence proof. Never sends, re-uploads or retries. */
export async function checkSentDocument(
  scope: DocumentScope,
  attempt: DocumentAttempt,
): Promise<SendResult> {
  if (!validDocumentAttempt(attempt) || !(await currentDocumentScope(scope, false))) return unknown;
  try {
    const rows = await api<MessageView[]>(
      `/api/v1/conversations/${scope.conversationId}/messages?limit=50`,
      read,
    );
    if (!Array.isArray(rows)) return unknown;
    const matches = rows.filter((row) => row?.clientId === attempt.clientId);
    return matches.length === 1 && exactSentDocument(matches[0], scope, attempt, allowLoopback())
      ? { ok: true }
      : unknown;
  } catch {
    return unknown;
  }
}
