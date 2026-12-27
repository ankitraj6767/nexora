import type {
  ConversationView,
  MediaRendition,
  MediaView,
  MessageView,
  UploadTicket,
} from './types';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const VERIFIED_DOCUMENT_TYPES = ['application/pdf', 'text/plain', 'text/csv'] as const;
const supportedDocument = (value: string): boolean =>
  (VERIFIED_DOCUMENT_TYPES as readonly string[]).includes(value);
const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;
export type DocumentConfig = { allowedTypes: string[]; maxBytes: number };
export type DocumentScope = { viewerId: string; conversationId: string };
export type DocumentSelection = { contentType: string; byteSize: number };
export type DocumentAsset = DocumentSelection & { assetId: string };
export type DocumentAttempt = DocumentAsset & { clientId: string };
export type DocumentStatus =
  | 'PENDING'
  | 'UPLOADED'
  | 'PROCESSING'
  | 'READY'
  | 'FAILED'
  | 'REJECTED';
const statuses: readonly unknown[] = [
  'PENDING',
  'UPLOADED',
  'PROCESSING',
  'READY',
  'FAILED',
  'REJECTED',
];
const uuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
export function checkedDocumentConfig(raw: unknown): DocumentConfig | null {
  const config = object(raw);
  if (
    !Array.isArray(config?.allowedTypes) ||
    config.allowedTypes.length === 0 ||
    config.allowedTypes.length > 64 ||
    typeof config.maxBytes !== 'number' ||
    !Number.isSafeInteger(config.maxBytes) ||
    config.maxBytes <= 0
  )
    return null;
  const types = config.allowedTypes as unknown[];
  if (
    !types.every(
      (type): type is string =>
        typeof type === 'string' &&
        type.length <= 128 &&
        MIME.test(type) &&
        !type.startsWith('image/') &&
        !type.startsWith('audio/') &&
        !type.startsWith('video/'),
    )
  )
    return null;
  if (new Set(types).size !== types.length) return null;
  const supported = types.filter(supportedDocument);
  return supported.length ? { allowedTypes: supported, maxBytes: config.maxBytes } : null;
}
export function documentSelectionAllowed(
  selection: DocumentSelection,
  config: DocumentConfig,
): boolean {
  return (
    !!selection &&
    typeof selection.contentType === 'string' &&
    config.allowedTypes.includes(selection.contentType) &&
    Number.isSafeInteger(selection.byteSize) &&
    selection.byteSize > 0 &&
    selection.byteSize <= config.maxBytes
  );
}
export function validDocumentScope(scope: DocumentScope): boolean {
  return !!scope && uuid(scope.viewerId) && uuid(scope.conversationId);
}
export function validDocumentAsset(asset: DocumentAsset): boolean {
  return (
    !!asset &&
    uuid(asset.assetId) &&
    typeof asset.contentType === 'string' &&
    supportedDocument(asset.contentType) &&
    Number.isSafeInteger(asset.byteSize) &&
    asset.byteSize > 0
  );
}
export function validDocumentAttempt(attempt: DocumentAttempt): boolean {
  return validDocumentAsset(attempt) && uuid(attempt.clientId);
}
/** Native current conversation GET establishes membership; a capped participant projection is not authority. */
export function exactDocumentConversation(
  raw: ConversationView | undefined,
  scope: DocumentScope,
  write: boolean,
): boolean {
  if (
    !validDocumentScope(scope) ||
    raw?.id !== scope.conversationId ||
    (raw.type !== 'DIRECT' && raw.type !== 'GROUP') ||
    (raw.ownRole !== 'MEMBER' && raw.ownRole !== 'ADMIN') ||
    (raw.readOnly != null && typeof raw.readOnly !== 'boolean')
  )
    return false;
  const request = raw.request;
  if (
    request != null &&
    (!uuid(request.requestId) ||
      typeof request.incoming !== 'boolean' ||
      !['PENDING', 'ACCEPTED', 'DECLINED'].includes(request.state))
  )
    return false;
  return (
    !write ||
    (raw.readOnly !== true &&
      (!request ||
        request.state === 'ACCEPTED' ||
        (request.state === 'PENDING' && !request.incoming)))
  );
}
function safeUrl(raw: unknown, allowLoopback: boolean): raw is string {
  if (typeof raw !== 'string' || raw.length > 8192) return false;
  try {
    const url = new URL(raw);
    return (
      !url.username &&
      !url.password &&
      !url.hash &&
      (url.protocol === 'https:' ||
        (allowLoopback &&
          url.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    );
  } catch {
    return false;
  }
}
function future(raw: unknown, now: number): raw is string {
  return typeof raw === 'string' && Number.isFinite(Date.parse(raw)) && Date.parse(raw) > now;
}
/** Signed upload ticket is a credential, returned only to the initiating browser. */
export function exactDocumentTicket(
  raw: unknown,
  selection: DocumentSelection,
  allowLoopback: boolean,
  now = Date.now(),
): UploadTicket | null {
  const ticket = object(raw),
    headers = object(ticket?.headers);
  if (
    !ticket ||
    !uuid(ticket.assetId) ||
    !uuid(ticket.ticketId) ||
    ticket.method !== 'PUT' ||
    !safeUrl(ticket.url, allowLoopback) ||
    !future(ticket.expiresAt, now) ||
    !headers ||
    Object.keys(headers).length > 32
  )
    return null;
  const normalized = new Set<string>();
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    if (
      !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name) ||
      normalized.has(key) ||
      typeof value !== 'string' ||
      /[\r\n]/.test(value)
    )
      return null;
    if (
      (key === 'content-type' && value !== selection.contentType) ||
      (key === 'content-length' && value !== String(selection.byteSize))
    )
      return null;
    normalized.add(key);
  }
  if (!normalized.has('content-type') || !normalized.has('content-length')) return null;
  return {
    assetId: ticket.assetId,
    ticketId: ticket.ticketId,
    url: ticket.url,
    method: 'PUT',
    headers: headers as Record<string, string>,
    expiresAt: ticket.expiresAt,
  };
}
/** Only the native scanned ORIGINAL is a document download; never a fallback rendition or unsafe URL. */
export function documentOriginal(
  raw: MediaView | undefined,
  allowLoopback: boolean,
  now = Date.now(),
): MediaRendition | null {
  if (
    raw?.kind !== 'DOCUMENT' ||
    raw.status !== 'READY' ||
    typeof raw.contentType !== 'string' ||
    !supportedDocument(raw.contentType) ||
    !Array.isArray(raw.renditions) ||
    raw.renditions.length !== 1
  )
    return null;
  const original = raw.renditions[0];
  return original?.variant === 'ORIGINAL' &&
    original.contentType === raw.contentType &&
    Number.isSafeInteger(original.byteSize) &&
    original.byteSize > 0 &&
    safeUrl(original.url, allowLoopback) &&
    future(original.expiresAt, now)
    ? original
    : null;
}
/** READY is proved only by its scanned authorized original of the selected MIME and exact bytes. */
export function exactDocumentMedia(
  raw: MediaView | undefined,
  asset: DocumentAsset,
  allowLoopback: boolean,
  now = Date.now(),
): DocumentStatus | null {
  if (
    !validDocumentAsset(asset) ||
    raw?.id !== asset.assetId ||
    raw.kind !== 'DOCUMENT' ||
    raw.contentType !== asset.contentType ||
    !statuses.includes(raw.status)
  )
    return null;
  if (
    raw.status === 'READY' &&
    documentOriginal(raw, allowLoopback, now)?.byteSize !== asset.byteSize
  )
    return null;

  return raw.status as DocumentStatus;
}
export function exactSentDocument(
  message: MessageView | undefined,
  scope: DocumentScope,
  attempt: DocumentAttempt,
  allowLoopback: boolean,
  now = Date.now(),
): boolean {
  return (
    validDocumentScope(scope) &&
    validDocumentAttempt(attempt) &&
    !!message &&
    uuid(message.id) &&
    message.conversationId === scope.conversationId &&
    message.senderId === scope.viewerId &&
    message.clientId === attempt.clientId &&
    message.kind === 'DOCUMENT' &&
    (message.body ?? '') === '' &&
    message.replyToMessageId == null &&
    message.deletedForEveryone === false &&
    message.editedFlag === false &&
    message.pendingReview === false &&
    Array.isArray(message.media) &&
    message.media.length === 1 &&
    exactDocumentMedia(message.media[0], attempt, allowLoopback, now) === 'READY'
  );
}
