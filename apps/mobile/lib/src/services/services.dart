import 'package:flutter/widgets.dart';

import '../core/api_client.dart';
import '../core/local_store.dart';
import '../core/realtime_client.dart';
import '../core/token_store.dart';
import 'account_service.dart';
import 'auth_service.dart';
import 'comment_service.dart';
import 'community_service.dart';
import 'discovery_service.dart';
import 'feed_service.dart';
import 'media_service.dart';
import 'message_service.dart';
import 'notification_service.dart';
import 'outbox.dart';
import 'page_service.dart';
import 'post_service.dart';
import 'push_service.dart';
import 'session_controller.dart';
import 'settings_controller.dart';
import 'social_sign_in.dart';
import 'social_service.dart';
import 'story_service.dart';

/// The app's dependencies, constructed once at startup and passed down through [NexoraScope].
///
/// Hand-wired rather than reached for a service-locator package: it keeps construction order — and
/// therefore the single `onAuthLost` wiring and the one place the realtime client learns about
/// sign-out — in one visible place. A registry would scatter that across whichever file happened to
/// resolve a dependency first.
class Services {
  Services._({
    required this.api,
    required this.realtime,
    required this.store,
    required this.auth,
    required this.session,
    required this.settings,
    required this.config,
    required this.feed,
    required this.posts,
    required this.outbox,
    required this.comments,
    required this.reactions,
    required this.social,
    required this.profiles,
    required this.notifications,
    required this.messages,
    required this.media,
    required this.stories,
    required this.communities,
    required this.events,
    required this.pages,
    required this.discovery,
    required this.bookmarks,
    required this.account,
    required this.moderation,
    required this.analytics,
    required this.push,
    required this.providers,
  });

  final NexoraApiClient api;
  final RealtimeClient realtime;
  final LocalStore store;
  final AuthService auth;
  final SessionController session;
  final SettingsController settings;
  final ConfigService config;
  final FeedService feed;
  final PostService posts;
  final Outbox outbox;
  final CommentService comments;
  final ReactionService reactions;
  final SocialService social;
  final ProfileService profiles;
  final NotificationService notifications;
  final MessageService messages;
  final MediaService media;
  final StoryService stories;
  final CommunityService communities;
  final EventService events;
  final PageService pages;
  final DiscoveryService discovery;
  final BookmarkService bookmarks;
  final AccountService account;
  final ModerationService moderation;
  final AnalyticsService analytics;
  final PushService push;

  /// The native Google and Apple sheets.
  final SocialSignIn providers;

  factory Services.create() {
    final store = LocalStore();
    final api = NexoraApiClient(tokenStore: TokenStore());
    final realtime = RealtimeClient(api: api);
    final auth = AuthService(api);
    final session = SessionController(api: api, auth: auth, store: store);
    final posts = PostService(api);
    final outbox = Outbox(store: store, posts: posts);
    final push = PushService(api: api);
    // Unregistered while the session can still authenticate the request.
    session.beforeSignOut = push.unregister;

    // The socket follows the session rather than being started by whichever screen needs it first.
    // Wired here because this is the only place that can see both, and because a screen-owned socket
    // reconnects on every navigation.
    var previous = session.status;
    session.addListener(() {
      final enteredSignedIn = session.status == AuthStatus.signedIn && previous != AuthStatus.signedIn;
      previous = session.status;
      if (session.status == AuthStatus.signedIn) {
        realtime.start();
        // Once per sign-in, not on every profile refresh, and not awaited: the permission prompt and
        // token fetch must not hold up the feed.
        if (enteredSignedIn) push.register();
        // Anything composed offline goes out as soon as there is a validated session. Deliberately not
        // awaited: a queued post must not delay the first frame of the feed.
        outbox.drain();
      } else {
        realtime.stop();
        // Only on a real sign-out. `unreachable` also lands here in status terms but must keep the queue:
        // a person whose session could not be validated has not signed out, and discarding what they wrote
        // would be the exact loss this queue exists to prevent.
        if (session.status == AuthStatus.signedOut) outbox.clear();
      }
    });

    // Draining on the connectivity edge is what turns the queue from a graveyard into an outbox. The API
    // client already detects reachability for its offline banner, so this reuses that signal rather than
    // adding a second connectivity mechanism that could disagree with it.
    api.onReachabilityChanged = (reachable) {
      if (reachable && session.status == AuthStatus.signedIn) outbox.drain();
    };

    return Services._(
      api: api,
      realtime: realtime,
      store: store,
      auth: auth,
      session: session,
      settings: SettingsController(store),
      config: ConfigService(api),
      feed: FeedService(api),
      posts: posts,
      outbox: outbox,
      comments: CommentService(api),
      reactions: ReactionService(api),
      social: SocialService(api),
      profiles: ProfileService(api),
      notifications: NotificationService(api),
      messages: MessageService(api),
      media: MediaService(api),
      stories: StoryService(api),
      communities: CommunityService(api),
      events: EventService(api),
      pages: PageService(api),
      discovery: DiscoveryService(api, store),
      bookmarks: BookmarkService(api),
      account: AccountService(api),
      moderation: ModerationService(api),
      analytics: AnalyticsService(api),
      push: push,
      providers: const SocialSignIn(),
    );
  }

  void dispose() {
    analytics.flush();
    realtime.dispose();
    push.dispose();
    session.dispose();
    settings.dispose();
    outbox.dispose();
    api.dispose();
  }
}

/// Provides [Services] to the tree. `NexoraScope.of(context)` from any descendant.
class NexoraScope extends InheritedWidget {
  const NexoraScope({super.key, required this.services, required super.child});

  final Services services;

  static Services of(BuildContext context) {
    final scope = context.dependOnInheritedWidgetOfExactType<NexoraScope>();
    assert(scope != null, 'NexoraScope is missing from the widget tree.');
    return scope!.services;
  }

  @override
  bool updateShouldNotify(NexoraScope oldWidget) => oldWidget.services != services;
}
