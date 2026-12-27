'use server';
import { api, ApiError } from '@/lib/api';
import { verifyCurrentPostOwner } from '@/lib/post-owner-scope';
import {
  exactDocumentConversation,
  validDocumentScope,
  type DocumentAsset,
  type DocumentAttempt,
  type DocumentScope,
  type DocumentSelection,
  type DocumentStatus,
} from '@/lib/message-document-receipt';
import {
  exactSentVideo,
  exactVideoMedia,
  exactVideoTicket,
  validVideoAsset,
  validVideoAttempt,
  validVideoSelection,
} from '@/lib/message-video-receipt';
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
    const origin = new URL(process.env.NEXORA_API_URL ?? 'http://localhost:8080');
    return (
      origin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
    );
  } catch {
    return false;
  }
}
async function currentVideoScope(scope: DocumentScope, write: boolean): Promise<boolean> {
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
/** Capability is explicit native truth, never the browser's rendered flag or inferred provider. */
async function currentVideoCapability(): Promise<boolean> {
  try {
    return (
      (await api<MetaConfig>('/api/v1/meta/config', { anonymous: true, ...read }))?.capabilities
        ?.videoUpload === true
    );
  } catch {
    return false;
  }
}
export async function beginVideoUpload(
  scope: DocumentScope,
  selection: DocumentSelection,
): Promise<{ ok: true; ticket: UploadTicket } | { ok: false; unconfirmed: true }> {
  if (
    !validVideoSelection(selection) ||
    !(await currentVideoScope(scope, true)) ||
    !(await currentVideoCapability())
  )
    return unknown;
  try {
    const ticket = exactVideoTicket(
      await api<UploadTicket>('/api/v1/media/tickets', {
        method: 'POST',
        body: { contentType: selection.contentType, byteSize: selection.byteSize },
        expectedStatus: 201,
        rejectRedirect: true,
        noRetry: true,
      }),
      selection,
      allowLoopback(),
    );
    return ticket ? { ok: true, ticket } : unknown;
  } catch {
    return unknown;
  }
}
async function ownVideoStatus(asset: DocumentAsset): Promise<DocumentStatus | null> {
  try {
    return exactVideoMedia(
      await api<MediaView>(`/api/v1/media/${asset.assetId}`, read),
      asset,
      allowLoopback(),
    );
  } catch {
    return null;
  }
}
export async function readVideoStatus(
  scope: DocumentScope,
  asset: DocumentAsset,
): Promise<ReadResult> {
  if (!validVideoAsset(asset) || !(await currentVideoScope(scope, false))) return unknown;
  const status = await ownVideoStatus(asset);
  return status ? { ok: true, status } : unknown;
}
export async function completeVideoUpload(
  scope: DocumentScope,
  asset: DocumentAsset,
): Promise<ReadResult> {
  if (!validVideoAsset(asset) || !(await currentVideoScope(scope, true))) return unknown;
  const before = await ownVideoStatus(asset);
  if (!before) return unknown;
  if (before !== 'PENDING') return { ok: true, status: before };
  if (!(await currentVideoCapability())) return unknown;
  try {
    const status = exactVideoMedia(
      await api<MediaView>(`/api/v1/media/${asset.assetId}/complete`, { method: 'POST', ...read }),
      asset,
      allowLoopback(),
    );
    return status ? { ok: true, status } : unknown;
  } catch {
    return unknown;
  }
}
export async function sendVideoMessage(
  scope: DocumentScope,
  attempt: DocumentAttempt,
): Promise<SendResult> {
  if (
    !validVideoAttempt(attempt) ||
    !(await currentVideoScope(scope, true)) ||
    !(await currentVideoCapability()) ||
    (await ownVideoStatus(attempt)) !== 'READY'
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
    return exactSentVideo(receipt?.message, scope, attempt, allowLoopback())
      ? { ok: true }
      : unknown;
  } catch (error) {
    if (error instanceof ApiError && [400, 422, 429].includes(error.status))
      return { ok: false, error: error.message };
    return unknown;
  }
}
/** Read-only current authorized review, never replay or re-upload the immutable media/key. */
export async function checkSentVideo(
  scope: DocumentScope,
  attempt: DocumentAttempt,
): Promise<SendResult> {
  if (!validVideoAttempt(attempt) || !(await currentVideoScope(scope, false))) return unknown;
  try {
    const rows = await api<MessageView[]>(
      `/api/v1/conversations/${scope.conversationId}/messages?limit=50`,
      read,
    );
    if (!Array.isArray(rows)) return unknown;
    const matches = rows.filter((row) => row?.clientId === attempt.clientId);
    return matches.length === 1 && exactSentVideo(matches[0], scope, attempt, allowLoopback())
      ? { ok: true }
      : unknown;
  } catch {
    return unknown;
  }
}
