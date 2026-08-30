/**
 * Types that are not part of any single API response.
 *
 * ## How this differs from `@nexora/contracts`
 *
 * `@nexora/contracts` is generated from the server's OpenAPI document and describes *endpoint shapes*.
 * Nothing may be hand-written there, because a hand-written type is a claim about another program that
 * cannot be checked.
 *
 * This package holds the opposite: types that no endpoint defines and the server therefore cannot
 * describe. Branded identifiers, the cursor wrapper, the Server Action result envelope. They are
 * hand-written because there is nothing to generate them from — but none of them restates a server
 * shape, so none of them can drift from one.
 *
 * The test for whether something belongs here: if the server changed, would this type be wrong? If yes
 * it belongs in `contracts`. If it would merely be *unused*, it belongs here.
 */

// ---------------------------------------------------------------------------- branded identifiers

/**
 * The branding mechanism.
 *
 * A phantom property that exists only in the type system — it is never present at runtime, so a
 * `UserId` is a plain string on the wire and in JSON, with zero cost.
 *
 * `declare const` inside the intersection rather than a real property, so the brand cannot be
 * constructed accidentally and cannot be enumerated.
 */
declare const brand: unique symbol;

type Branded<T, TBrand extends string> = T & { readonly [brand]: TBrand };

/**
 * Identifiers, each distinct from the others.
 *
 * ## Why bother, when they are all UUIDs
 *
 * Because they are all UUIDs. Every id in this system is a `uuid7` string, so the compiler cannot tell
 * a post id from a user id from a conversation id, and every function that takes two of them has a
 * silent argument-order bug available to it. `reportContent(postId, userId)` and
 * `reportContent(userId, postId)` are both well typed today.
 *
 * That is not hypothetical for this product. The moderation and privacy paths pass ids in pairs
 * constantly — viewer and target, blocker and blocked, reporter and subject — and the pairs are
 * order-significant precisely because a relationship is not symmetric. Getting one backwards is an
 * authorization bug, and it is the kind that passes review because both arguments look identical.
 *
 * ## Why not enforce this everywhere at once
 *
 * Because a brand is only useful at the boundary where a value is created. Applying these across
 * existing call sites would be a large mechanical change whose only immediate effect is churn. They are
 * introduced here so new code can use them, and so `asUserId` at a parse boundary is the cheap way to
 * get the guarantee where it matters most.
 */
export type UserId = Branded<string, 'UserId'>;
export type PostId = Branded<string, 'PostId'>;
export type CommentId = Branded<string, 'CommentId'>;
export type ConversationId = Branded<string, 'ConversationId'>;
export type MessageId = Branded<string, 'MessageId'>;
export type CommunityId = Branded<string, 'CommunityId'>;
export type MediaAssetId = Branded<string, 'MediaAssetId'>;
export type NotificationId = Branded<string, 'NotificationId'>;
export type CaseId = Branded<string, 'CaseId'>;
export type SessionId = Branded<string, 'SessionId'>;

/**
 * An opaque pagination cursor.
 *
 * Branded so it cannot be built by hand or read as a number. The server signs these and binds them to
 * `{principalId, endpointId, filterHash}` with a one-hour TTL, so a client that constructs, decodes or
 * reuses one across endpoints gets `400 INVALID_CURSOR` — which is a confusing error to debug from a
 * type that says `string`.
 */
export type Cursor = Branded<string, 'Cursor'>;

/**
 * An ISO-8601 instant, as the API sends it.
 *
 * Branded to keep it distinct from a formatted, human-facing date string. Rendering a raw timestamp
 * into the UI is a real and easy mistake, and the two are both `string`.
 */
export type IsoTimestamp = Branded<string, 'IsoTimestamp'>;

/**
 * The uuid7 shape every id in this system uses.
 *
 * Version nibble `7` and variant bits `10xx` are both checked, so this rejects a v4 UUID as well as a
 * malformed one. Deliberately narrow: an id that reaches the client is one the server generated, so
 * anything else is either a bug or a probe.
 */
const UUID7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** True when the value looks like an id this system could have issued. */
export function isUuid7(value: string): boolean {
  return UUID7.test(value);
}

/**
 * Brand a string as a specific id type, checking the shape first.
 *
 * The check is what makes this worth having over a cast. A bare `as UserId` moves the lie one line
 * later; this refuses at the boundary, which is where a malformed id can still be reported usefully.
 *
 * @throws TypeError when the value is not a uuid7
 */
function brandId<T extends string>(value: string, kind: string): T {
  if (!isUuid7(value)) {
    // The value is included because an id is not secret and the message is useless without it.
    throw new TypeError(`Not a valid ${kind}: ${JSON.stringify(value)}`);
  }
  return value as T;
}

export const asUserId = (value: string): UserId => brandId<UserId>(value, 'UserId');
export const asPostId = (value: string): PostId => brandId<PostId>(value, 'PostId');
export const asCommentId = (value: string): CommentId => brandId<CommentId>(value, 'CommentId');
export const asConversationId = (value: string): ConversationId =>
  brandId<ConversationId>(value, 'ConversationId');
export const asMessageId = (value: string): MessageId => brandId<MessageId>(value, 'MessageId');
export const asCommunityId = (value: string): CommunityId =>
  brandId<CommunityId>(value, 'CommunityId');
export const asMediaAssetId = (value: string): MediaAssetId =>
  brandId<MediaAssetId>(value, 'MediaAssetId');
export const asNotificationId = (value: string): NotificationId =>
  brandId<NotificationId>(value, 'NotificationId');
export const asCaseId = (value: string): CaseId => brandId<CaseId>(value, 'CaseId');
export const asSessionId = (value: string): SessionId => brandId<SessionId>(value, 'SessionId');

/**
 * Brand a cursor without validating it.
 *
 * Deliberately unchecked: a cursor is an opaque signed token whose format is the server's business, and
 * a client that validated its shape would break the moment the signing scheme changed. The brand here
 * documents provenance, not correctness.
 */
export const asCursor = (value: string): Cursor => value as Cursor;

/** Brand a timestamp the API sent. Unchecked, for the same reason as {@link asCursor}. */
export const asIsoTimestamp = (value: string): IsoTimestamp => value as IsoTimestamp;

// ---------------------------------------------------------------------------- action results

/**
 * The result of a mutation, as a value rather than an exception.
 *
 * ## Why this shape
 *
 * Both apps drive mutations through Server Actions, which must return a serialisable value — a thrown
 * error becomes an opaque "an error occurred" in production because Next redacts server exceptions
 * before they reach the client. So the failure has to be part of the return type, and it has to carry
 * the server's `code` rather than only a message, because clients branch on codes and never on prose
 * (`docs/api/API_SPEC.md` §4).
 *
 * ## Why `code` is required on failure
 *
 * Without it every failure renders as the same generic message, which is what makes the difference
 * between "this list is private" and "this list is empty" disappear — a distinction `apps/web` goes to
 * some trouble to preserve.
 */
export type ActionSuccess<T> = {
  readonly ok: true;
  readonly value: T;
};

export type ActionFailure = {
  readonly ok: false;
  /** The server's stable error code, e.g. `POST_NOT_FOUND`. Never a message. */
  readonly code: string;
  /** Already localised by the server. Safe to render. */
  readonly message: string;
  /** Quotable by a user to support. Present whenever the failure came from the API. */
  readonly requestId?: string;
  /** Field-level problems, keyed by field name, for a form to render inline. */
  readonly fields?: Readonly<Record<string, string>>;
};

export type ActionResult<T> = ActionSuccess<T> | ActionFailure;

export const succeed = <T>(value: T): ActionSuccess<T> => ({ ok: true, value });

export const fail = (
  code: string,
  message: string,
  extra?: { requestId?: string; fields?: Record<string, string> },
): ActionFailure => ({
  ok: false,
  code,
  message,
  ...(extra?.requestId === undefined ? {} : { requestId: extra.requestId }),
  ...(extra?.fields === undefined ? {} : { fields: extra.fields }),
});

// ---------------------------------------------------------------------------- pagination

/**
 * A cursor-paginated page.
 *
 * `nextCursor` absent means the end. A **short page does not** — the privacy gate drops items during
 * hydration, so a page of three when ten were asked for is normal and is not the end of the list. This
 * is stated on the type because assuming otherwise silently truncates every list in the product, and it
 * is the single most common way a cursor-paginated UI goes wrong.
 */
export type Page<T> = {
  readonly items: readonly T[];
  readonly nextCursor?: Cursor;
};

/** True when another page exists. Exists so no call site has to remember the rule above. */
export function hasMore<T>(page: Page<T>): boolean {
  return page.nextCursor !== undefined;
}
