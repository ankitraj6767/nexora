/**
 * The analytics event catalogue, from brief §46.
 *
 * ## Status: this is a schema, and nothing sends these yet
 *
 * Stated first because brief §69 forbids implying a capability that does not exist. There is no
 * `analytics` module on the server and no ingestion endpoint, so `POST /api/v1/analytics/events` does
 * not exist. Nothing in this package performs a network call, and {@link createAnalytics} defaults to a
 * transport that drops events on the floor and says so.
 *
 * The catalogue exists ahead of the endpoint on purpose. The property names are the schema the ingestion
 * table and every downstream query will be built on, and they are far cheaper to argue about here than
 * after a month of data has been written under the wrong names.
 *
 * ## Why a discriminated union rather than `track(name, props)`
 *
 * `track(name: string, props: Record<string, unknown>)` is the usual shape and it cannot be reviewed. A
 * typo in an event name creates a new event that silently never appears in a dashboard; a missing
 * property produces rows that are useless for the one question the event existed to answer, and nothing
 * notices until somebody writes the query weeks later.
 *
 * Here the event name and its required properties are one type, so `video_25_percent` without a
 * `videoId` and a `positionMs` does not compile. That is the entire value of the package.
 *
 * ## Privacy
 *
 * Brief §46 requires respecting consent, and §57 requires data minimisation. Two rules are structural
 * rather than advisory:
 *
 * - **No event carries content.** There is no `postBody`, no `messageText`, no `searchQuery`. A search
 *   event carries `resultCount` and `queryLength`, never the query — a query is user content and often
 *   sensitive, and the analytics questions worth asking ("do people who search find anything?") are
 *   answerable without it.
 * - **Consent is re-verified server-side.** The client's `consent` flag below is a hint, not a control.
 *   The server must re-check the account's stored preference on ingestion, because a client flag is
 *   attacker-controlled and a stale client can hold a preference the user has since revoked.
 */

// ---------------------------------------------------------------------------- envelope

/** Which surface produced the event. Low cardinality, and one of the few universally useful splits. */
export type AnalyticsPlatform = 'web' | 'android' | 'ios' | 'admin';

/**
 * The context every event carries.
 *
 * `anonymousId` is present even when `userId` is, so a session that begins before sign-in and continues
 * after it can be stitched — which is the only way registration funnel numbers are correct.
 */
export type AnalyticsContext = {
  /** Absent before sign-in. Never invented client-side; the server attaches it from the session. */
  readonly userId?: string;
  /** A per-install identifier. Required, because pre-auth events are otherwise unattributable. */
  readonly anonymousId: string;
  readonly sessionId: string;
  readonly platform: AnalyticsPlatform;
  readonly appVersion: string;
  /** ISO-8601, set by the client so an event queued offline keeps the time it happened. */
  readonly occurredAt: string;
};

/**
 * A complete event ready for transport.
 *
 * `eventId` is client-generated and is what makes ingestion idempotent: a queued event delivered twice
 * after a network retry must not become two rows, and only the client can know they are the same event.
 */
export type AnalyticsEnvelope = {
  readonly eventId: string;
  readonly context: AnalyticsContext;
  readonly event: AnalyticsEvent;
};

// ---------------------------------------------------------------------------- the catalogue

/** Lifecycle and onboarding. */
type LifecycleEvents =
  | { readonly name: 'app_opened'; readonly cold: boolean }
  | { readonly name: 'registration_started'; readonly method: 'email' | 'phone' | 'oauth' }
  | { readonly name: 'registration_completed'; readonly method: 'email' | 'phone' | 'oauth' }
  | {
      readonly name: 'login_completed';
      readonly method: 'password' | 'passkey' | 'oauth' | 'otp';
      readonly mfaUsed: boolean;
    }
  /**
   * `stepsSkipped` rather than a boolean per step: onboarding steps change, and a per-step boolean makes
   * every change a schema migration. The count answers the question that matters — where people drop.
   */
  | {
      readonly name: 'onboarding_completed';
      readonly stepsCompleted: number;
      readonly stepsSkipped: number;
    };

/** Feed and posts. */
type FeedEvents =
  | {
      readonly name: 'feed_impression';
      readonly feedKind: 'HOME' | 'FOLLOWING' | 'FRIENDS' | 'DISCOVER' | 'COMMUNITY';
      readonly itemCount: number;
      /** Which page of the cursor walk. Distinguishes a first load from deep scrolling. */
      readonly page: number;
      /** The ranker's version, so a metric change can be attributed to a weight change. */
      readonly rankingVersion: number;
    }
  | {
      readonly name: 'post_impression';
      readonly postId: string;
      /** Position within the page, for position-bias correction when ranking is evaluated. */
      readonly position: number;
      readonly feedKind: string;
    }
  | {
      readonly name: 'post_opened';
      readonly postId: string;
      readonly from: 'feed' | 'profile' | 'search' | 'notification' | 'link';
    }
  | {
      readonly name: 'post_created';
      readonly postId: string;
      readonly audience: string;
      readonly mediaCount: number;
      readonly hasPoll: boolean;
      readonly bodyLength: number;
    };

/** Engagement. Note `reaction_added` carries the type, because which reaction is the interesting part. */
type EngagementEvents =
  | { readonly name: 'reaction_added'; readonly postId: string; readonly reactionType: string }
  | {
      readonly name: 'comment_created';
      readonly postId: string;
      readonly isReply: boolean;
      readonly bodyLength: number;
    }
  | {
      readonly name: 'share_created';
      readonly postId: string;
      readonly destination: 'copy_link' | 'repost' | 'quote' | 'message' | 'external';
    }
  | { readonly name: 'bookmark_added'; readonly postId: string }
  /**
   * Negative signals, and they are first-class rather than an afterthought.
   *
   * Brief §47 is explicit that time spent must not be the only optimisation target, and these are what
   * make a counter-metric possible at all. A ranking change that raises engagement and doubles the hide
   * rate has made the product worse, and without this event that is invisible.
   */
  | {
      readonly name: 'post_hidden';
      readonly postId: string;
      readonly reason: 'not_interested' | 'mute_author' | 'unfollow_author';
    }
  | {
      readonly name: 'negative_feedback';
      readonly targetType: 'POST' | 'COMMENT' | 'PROFILE';
      readonly targetId: string;
    };

/** Graph and discovery. */
type GraphEvents =
  | { readonly name: 'profile_viewed'; readonly targetUserId: string; readonly from: string }
  | { readonly name: 'follow_created'; readonly targetUserId: string; readonly from: string }
  | { readonly name: 'friend_request_sent'; readonly targetUserId: string; readonly from: string }
  | {
      readonly name: 'search_performed';
      readonly scope: 'ALL' | 'PEOPLE' | 'POSTS' | 'HASHTAGS' | 'COMMUNITIES';
      /**
       * The length, never the query itself. A search query is user content and frequently sensitive, and
       * every analytics question worth asking here is answerable without it.
       */
      readonly queryLength: number;
      readonly resultCount: number;
    }
  | {
      readonly name: 'search_result_opened';
      readonly scope: string;
      readonly position: number;
      readonly resultType: string;
    };

/** Stories and video. The quartile events are what a watch-time model is eventually trained on. */
type MediaEvents =
  | { readonly name: 'story_viewed'; readonly storyId: string; readonly authorId: string }
  | { readonly name: 'story_completed'; readonly storyId: string; readonly authorId: string }
  | { readonly name: 'video_started'; readonly videoId: string; readonly autoplay: boolean }
  | { readonly name: 'video_25_percent'; readonly videoId: string; readonly positionMs: number }
  | { readonly name: 'video_50_percent'; readonly videoId: string; readonly positionMs: number }
  | { readonly name: 'video_75_percent'; readonly videoId: string; readonly positionMs: number }
  | { readonly name: 'video_completed'; readonly videoId: string; readonly durationMs: number }
  | { readonly name: 'video_replayed'; readonly videoId: string; readonly replayCount: number };

/** Messaging and notifications. */
type CommunicationEvents =
  | {
      readonly name: 'message_sent';
      readonly conversationId: string;
      readonly isGroup: boolean;
      /** The kind, never the content. */
      readonly contentKind: 'text' | 'image' | 'video' | 'voice' | 'document' | 'gif';
    }
  | {
      readonly name: 'notification_received';
      readonly category: string;
      readonly channel: 'in_app' | 'push' | 'email';
    }
  | {
      readonly name: 'notification_opened';
      readonly category: string;
      readonly channel: 'in_app' | 'push' | 'email';
    };

/** Every event this product emits. */
export type AnalyticsEvent =
  | LifecycleEvents
  | FeedEvents
  | EngagementEvents
  | GraphEvents
  | MediaEvents
  | CommunicationEvents;

/** The name of any event in the catalogue. */
export type AnalyticsEventName = AnalyticsEvent['name'];

/** The full set of names at runtime, for a server-side allow-list or a test. */
export const ANALYTICS_EVENT_NAMES = [
  'app_opened',
  'registration_started',
  'registration_completed',
  'login_completed',
  'onboarding_completed',
  'feed_impression',
  'post_impression',
  'post_opened',
  'post_created',
  'reaction_added',
  'comment_created',
  'share_created',
  'bookmark_added',
  'post_hidden',
  'negative_feedback',
  'profile_viewed',
  'follow_created',
  'friend_request_sent',
  'search_performed',
  'search_result_opened',
  'story_viewed',
  'story_completed',
  'video_started',
  'video_25_percent',
  'video_50_percent',
  'video_75_percent',
  'video_completed',
  'video_replayed',
  'message_sent',
  'notification_received',
  'notification_opened',
] as const satisfies readonly AnalyticsEventName[];

/**
 * Compile-time completeness check.
 *
 * `satisfies` above proves every string in the array is a real event name. This proves the converse —
 * that every event name is in the array — so adding an event to the union without adding it here is a
 * type error rather than a name the server's allow-list will silently reject at runtime.
 */
type MissingFromRuntimeList = Exclude<AnalyticsEventName, (typeof ANALYTICS_EVENT_NAMES)[number]>;
const _everyEventIsListed: MissingFromRuntimeList extends never ? true : never = true;
void _everyEventIsListed;

// ---------------------------------------------------------------------------- transport

/**
 * Where events go. Implemented by the app; deliberately not implemented here.
 *
 * `send` takes a batch because a per-event request would be one network call per scroll frame for
 * `post_impression`.
 */
export type AnalyticsTransport = {
  send(batch: readonly AnalyticsEnvelope[]): Promise<void>;
};

/**
 * A transport that discards everything and says so once.
 *
 * The default, because there is no ingestion endpoint. It logs a single warning rather than one per
 * event, so a developer learns that analytics are not wired without the console becoming unusable.
 */
export function createNoopTransport(): AnalyticsTransport {
  let warned = false;
  return {
    send(batch) {
      if (!warned) {
        warned = true;
        // console.warn needs no suppression: the shared config permits `warn` and `error` and forbids
        // only `console.log`, because a stray log is noise while a warning is usually deliberate.
        console.warn(
          `[analytics] No ingestion endpoint is configured, so ${batch.length} event(s) were discarded. ` +
            'This is expected until the server-side analytics module exists.',
        );
      }
      return Promise.resolve();
    },
  };
}

export type AnalyticsOptions = {
  readonly transport?: AnalyticsTransport;
  /**
   * The user's consent, as the client understands it.
   *
   * A hint only. The server re-checks the stored preference on ingestion, because this flag is
   * attacker-controlled and because a client that has been open for an hour may be holding a preference
   * the user has since revoked. When false, nothing is queued at all — which is the stronger control,
   * since an event never collected cannot be mishandled.
   */
  readonly consent: boolean;
  /** Events are flushed once this many are queued. */
  readonly batchSize?: number;
};

/**
 * A typed, batching emitter.
 *
 * Small on purpose: it holds a queue and a flush, and it makes the *type* the valuable part. Anything
 * more (retry policy, offline persistence, sampling) depends on the platform — the mobile app needs a
 * durable queue in Drift, the web app does not — so it belongs in the app rather than here.
 */
export function createAnalytics(
  context: AnalyticsContext,
  options: AnalyticsOptions,
): {
  track(event: AnalyticsEvent): void;
  flush(): Promise<void>;
  queueDepth(): number;
} {
  const transport = options.transport ?? createNoopTransport();
  const batchSize = options.batchSize ?? 20;
  let queue: AnalyticsEnvelope[] = [];

  return {
    track(event) {
      if (!options.consent) {
        // Not queued, not buffered, not sent later. See AnalyticsOptions.consent.
        return;
      }
      queue.push({
        // crypto.randomUUID is available in every browser Nexora supports and in Node 19+. Generated
        // client-side because idempotent ingestion needs an id only the client can know is the same
        // across a retry.
        eventId: crypto.randomUUID(),
        context,
        event,
      });
      if (queue.length >= batchSize) {
        // Fire and forget: a failed flush must never surface as an error in a user's path. The events
        // are dropped, which is the correct trade for telemetry.
        void this.flush();
      }
    },

    async flush() {
      if (queue.length === 0) {
        return;
      }
      // Swapped out before awaiting, so events tracked during the await are not lost and not sent twice.
      const batch = queue;
      queue = [];
      try {
        await transport.send(batch);
      } catch {
        // Deliberately swallowed and deliberately not re-queued. Re-queueing on failure is how a
        // telemetry buffer grows without bound during an outage and then takes the tab's memory with it.
      }
    },

    queueDepth() {
      return queue.length;
    },
  };
}
