/**
 * The analytics events this app emits, typed against the server's registry.
 *
 * <h2>Why not `@nexora/analytics-events`</h2>
 * That package's shapes predate the ingestion endpoint and disagree with it in ways that lose data: its envelope
 * nests the event under `event` (the API reads `name` and `properties` at the top level), and several property
 * names differ from `docs/analytics/EVENT_SCHEMA.md` §3 (`videoId` where the registry says `itemId`, `from` where
 * it says `source`). The registry is `com.nexora.analytics.api.AnalyticsEventName` and the property names below
 * are the ones §3 documents, so what this app sends is what the dashboards read.
 *
 * <h2>What never appears here</h2>
 * Identifiers and enumerations only (§1.1). No body text, query text, handle, display name, email or URL — the
 * server drops an event carrying one (`PropertyDenyList`), and it is simpler never to have built one. Lengths
 * (`bodyLength`, `queryLength`) are the only derived facts about content a user typed.
 */

/** `N` fires without consent (strictly necessary); `R` requires the analytics consent. `EVENT_SCHEMA.md` §3. */
export type ConsentBucket = 'N' | 'R';

export type RegistrationMethod = 'email' | 'phone' | 'google' | 'apple';
export type LoginMethod = 'password' | 'phone' | 'google' | 'apple' | 'passkey';
export type ShareChannel = 'repost' | 'quote' | 'copy_link' | 'dm' | 'external';
export type NotificationChannel = 'in_app' | 'push' | 'email';

/** Where the viewer came from, derived from the previous in-app path. Never the path itself. */
export type NavigationSource =
  | 'feed'
  | 'profile'
  | 'search'
  | 'notification'
  | 'post'
  | 'discover'
  | 'messages'
  | 'reels'
  | 'stories'
  | 'saved'
  | 'community'
  | 'link'
  | 'other';

/** Every event this app emits, with the §3 properties it carries. Optional fields are omitted when unknown. */
export interface AnalyticsEventProperties {
  app_opened: { coldStart: boolean; startupMs?: number; fromNotification?: boolean };
  session_started: { screenCount: number };
  session_ended: { durationMs: number; screenCount: number };
  registration_started: { method: RegistrationMethod };
  registration_completed: { method: RegistrationMethod };
  login_completed: { method?: LoginMethod; mfaUsed: boolean };
  onboarding_completed: Record<string, never>;
  feed_impression: {
    feedKind: string;
    rankerVersion: number;
    postIds: string[];
    positions: number[];
    dwellMs: number[];
  };
  post_impression: {
    postId: string;
    position: number;
    feedKind: string;
    dwellMs: number;
    mediaVisible: boolean;
  };
  post_opened: { postId: string; source: NavigationSource };
  post_created: {
    audience: string;
    mediaCount: number;
    bodyLength: number;
    kind?: string;
    postId?: string;
  };
  reaction_added: {
    targetType: 'POST' | 'COMMENT';
    targetId: string;
    reactionType: string;
    previousType?: string;
  };
  comment_created: { postId: string; isReply: boolean; bodyLength: number; commentId?: string };
  share_created: { postId: string; channel: ShareChannel };
  profile_viewed: { targetUserId: string; source: NavigationSource; isOwn: boolean };
  follow_created: { targetUserId: string; source: string; requiredApproval?: boolean };
  friend_request_sent: { targetUserId: string; source: string };
  story_viewed: { storyId: string; authorId: string; position: number };
  story_completed: { storyId: string; watchedMs: number; segmentIndex: number };
  video_started: { itemId: string; autoplay: boolean; isMetered: boolean; startupMs?: number };
  video_25_percent: { itemId: string; watchedMs: number };
  video_50_percent: { itemId: string; watchedMs: number };
  video_75_percent: { itemId: string; watchedMs: number };
  video_completed: { itemId: string; watchedMs: number; loopCount: number };
  video_replayed: { itemId: string; replayIndex: number };
  message_sent: {
    conversationId: string;
    kind: string;
    bodyLength: number;
    hasAttachment: boolean;
    viaWebsocket: boolean;
    queuedOffline: boolean;
    sendMs: number;
  };
  search_performed: { queryLength: number; type: string; resultCount: number };
  search_result_opened: { resultType: string; position: number; resultId: string };
  notification_opened: { notificationId: string; category: string; channel: NotificationChannel };
}

export type AnalyticsEventName = keyof AnalyticsEventProperties;

/**
 * Each name's bucket, mirroring `AnalyticsEventName.java`. A `Record` over the union, so adding an event above
 * without deciding its bucket is a type error rather than a silently ungated event.
 */
export const EVENT_BUCKET: Readonly<Record<AnalyticsEventName, ConsentBucket>> = {
  app_opened: 'N',
  session_started: 'R',
  session_ended: 'R',
  registration_started: 'N',
  registration_completed: 'N',
  login_completed: 'N',
  onboarding_completed: 'R',
  feed_impression: 'R',
  post_impression: 'R',
  post_opened: 'R',
  post_created: 'R',
  reaction_added: 'R',
  comment_created: 'R',
  share_created: 'R',
  profile_viewed: 'R',
  follow_created: 'R',
  friend_request_sent: 'R',
  story_viewed: 'R',
  story_completed: 'R',
  video_started: 'R',
  video_25_percent: 'R',
  video_50_percent: 'R',
  video_75_percent: 'R',
  video_completed: 'R',
  video_replayed: 'R',
  message_sent: 'R',
  search_performed: 'R',
  search_result_opened: 'R',
  notification_opened: 'R',
};

/**
 * The consent-gated events a consenting 13–17 account may contribute (`EVENT_SCHEMA.md` §4.1). Of the names above
 * the session health events and `onboarding_completed` are in that subset; everything about what somebody looked at or engaged with is not.
 * The server enforces this too — not sending is the stronger control.
 */
const MINOR_ELIGIBLE: ReadonlySet<AnalyticsEventName> = new Set([
  'onboarding_completed',
  'session_started',
  'session_ended',
]);

export function isEventName(value: unknown): value is AnalyticsEventName {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(EVENT_BUCKET, value);
}

/**
 * The client's own consent reading.
 *
 *   - `granted`: the account's `privacy.data.analytics_telemetry` is on.
 *   - `denied`: it is off — or we could not read it for a signed-in account, which fails closed.
 *   - `unknown`: nobody is signed in, so there is no account to have consented.
 */
export type ConsentState = 'granted' | 'denied' | 'unknown';

/**
 * Whether an event may be collected at all.
 *
 * A denial sends nothing, strictly-necessary events included. Without a recorded decision (`unknown`) only the
 * strictly-necessary bucket goes — the §3 `N` events exist precisely because registration and sign-in happen
 * before there is an account to hold a consent. Consent-gated events need a grant, no Global Privacy Control
 * signal, and — for a minor — membership of the §4.1 subset. Nothing refused here is buffered for later: an event
 * released on a later grant would be retroactive collection (§4).
 */
export function mayCollect(
  name: AnalyticsEventName,
  consent: ConsentState,
  options: { minor: boolean; globalPrivacyControl: boolean },
): boolean {
  if (consent === 'denied') {
    return false;
  }
  if (EVENT_BUCKET[name] === 'N') {
    return true;
  }
  if (consent !== 'granted' || options.globalPrivacyControl) {
    return false;
  }
  return !options.minor || MINOR_ELIGIBLE.has(name);
}

/** The documented context fields (§1). Nothing else goes in `context`. */
export interface WireContext {
  platform: 'web';
  appVersion: string;
  locale: string;
  timezone?: string;
  deviceClass?: 'low' | 'mid' | 'high';
  networkType?: string;
  isMetered: boolean;
  screen?: { width: number; height: number; density: number };
  consent: { analytics: boolean; version: number };
}

/** One event as `POST /api/v1/analytics/events` reads it (`EventEnvelope.java`). */
export interface WireEvent {
  eventId: string;
  name: AnalyticsEventName;
  schemaVersion: number;
  occurredAt: string;
  anonymousId: string;
  sessionId: string;
  context: WireContext;
  properties: Record<string, unknown>;
}

/** The consent notice version the settings screen records (`PrivacySettingsService.CONSENT_NOTICE_VERSION`). */
export const CONSENT_NOTICE_VERSION = 1;

/** §5: the server refuses a batch over 100 events; 32 KiB is the documented payload cap. */
export const MAX_BATCH_EVENTS = 100;
export const MAX_BATCH_BYTES = 32 * 1024;

/** The same-origin handler the queue posts to. See `app/api/analytics/route.ts`. */
export const ANALYTICS_ENDPOINT = '/api/analytics';

/** Events a server action queued for the browser to send. See `lib/analytics/pending.ts`. */
export const PENDING_EVENTS_COOKIE = 'nx_aev';

export interface PendingEvent {
  /** Nonsecret local owner/session marker, never forwarded as an event property. */
  scope: string;
  name: AnalyticsEventName;
  properties: Record<string, string | number | boolean>;
  /** Epoch milliseconds when the server action ran, so the event keeps the time it happened. */
  at: number;
}

/** Only fresh, scoped events produced by the same document owner may enter the browser queue.
 * No old unscoped or foreign marker is associated with the current authenticated session. */
export function readScopedPendingEvents(
  raw: string,
  scope: string | null,
  now: number,
): PendingEvent[] {
  if (!scope || raw.length > 16384) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(-5).flatMap((entry: unknown) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
      const { name, properties, at, scope: eventScope } = entry as Record<string, unknown>;
      if (
        eventScope !== scope ||
        !isEventName(name) ||
        typeof at !== 'number' ||
        !Number.isFinite(at) ||
        at > now ||
        now - at >= 10 * 60_000 ||
        !properties ||
        typeof properties !== 'object' ||
        Array.isArray(properties)
      )
        return [];
      const scalars = Object.fromEntries(
        Object.entries(properties as Record<string, unknown>).filter(
          (entry): entry is [string, string | number | boolean] =>
            ['string', 'number', 'boolean'].includes(typeof entry[1]),
        ),
      );
      return [{ scope, name, properties: scalars, at }];
    });
  } catch {
    return [];
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/**
 * A UUIDv7 (RFC 9562): 48 bits of Unix milliseconds, then random bits. The schema asks for v7 so event ids sort
 * by creation time, which keeps the dedup index append-mostly.
 */
export function uuidv7(now: number = Date.now()): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let time = now;
  for (let index = 5; index >= 0; index -= 1) {
    bytes[index] = time % 256;
    time = Math.floor(time / 256);
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Maps the previous in-app path to a coarse source. The path itself is never sent: it can carry a handle. */
export function sourceFromPath(previous: string | null): NavigationSource {
  if (!previous) {
    return 'link';
  }
  const prefixes: [string, NavigationSource][] = [
    ['/feed', 'feed'],
    ['/u/', 'profile'],
    ['/search', 'search'],
    ['/notifications', 'notification'],
    ['/p/', 'post'],
    ['/discover', 'discover'],
    ['/messages', 'messages'],
    ['/reels', 'reels'],
    ['/stories', 'stories'],
    ['/saved', 'saved'],
    ['/c/', 'community'],
    ['/communities', 'community'],
  ];
  for (const [prefix, source] of prefixes) {
    if (previous === prefix || previous.startsWith(prefix)) {
      return source;
    }
  }
  return 'other';
}
