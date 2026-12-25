import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;
import 'package:web_socket_channel/web_socket_channel.dart';

import '../core/api_client.dart';
import '../core/connectivity.dart';
import '../core/local_store.dart';
import '../core/realtime_client.dart';
import '../core/token_store.dart';
import 'account_service.dart';
import 'analytics_service.dart';
import 'auth_service.dart';
import 'badges.dart';
import 'comment_service.dart';
import 'community_service.dart';
import 'data_saver.dart';
import 'discovery_service.dart';
import 'feed_service.dart';
import 'invite_service.dart';
import 'media_service.dart';
import 'message_service.dart';
import 'notification_service.dart';
import 'outbox.dart';
import 'page_service.dart';
import 'post_service.dart';
import 'presence_service.dart';
import 'push_service.dart';
import 'session_controller.dart';
import 'settings_controller.dart';
import 'social_sign_in.dart';
import 'social_service.dart';
import 'story_service.dart';
import 'translation_service.dart';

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
    required this.invites,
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
    required this.network,
    required this.dataSaver,
    required this.badges,
    required this.presence,
    required this.translation,
    // Named parameters cannot be private, so the subscriptions are assigned rather than initialised.
    // ignore_for_file: prefer_initializing_formals
    required StreamSubscription<bool> connectivitySubscription,
    required StreamSubscription<void> regainedSubscription,
  })  : _connectivitySubscription = connectivitySubscription,
        _regainedSubscription = regainedSubscription;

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

  /// The viewer's own invite links, and the anonymous preview a link opens to.
  final InviteService invites;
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

  /// Online/offline, from the device's interfaces and the API's reachability together.
  final NetworkStatus network;

  /// Whether to save data right now: the Settings choice applied to the connection type.
  final DataSaver dataSaver;

  /// Unread counts shared by the Messages tab and Home's notification bell.
  final BadgeCounts badges;

  /// The viewer's own presence heartbeat, and other people's presence as the server lets the viewer see it.
  final PresenceService presence;

  /// "See translation" for posts and comments, when the server has a provider (`capabilities.translation`).
  final TranslationService translation;

  final StreamSubscription<bool> _connectivitySubscription;
  final StreamSubscription<void> _regainedSubscription;

  /// Builds the container.
  ///
  /// Every parameter is optional and exists for tests: a widget or integration test passes a `MockClient`,
  /// an in-memory secure store, a fake push platform and a scripted connectivity source, and gets the real
  /// wiring — the same session listener, the same outbox drain, the same router redirect — rather than a
  /// hand-assembled imitation of it that could pass while the app is broken.
  factory Services.create({
    http.Client? httpClient,
    FlutterSecureStorage? secureStorage,
    PushPlatform? pushPlatform,
    ConnectivitySource? connectivity,
    WebSocketChannel Function(Uri url)? realtimeConnect,
    SocialSignIn providers = const SocialSignIn(),
    bool analyticsTimers = true,
    bool presenceHeartbeat = true,
  }) {
    final store = LocalStore(secureStorage);
    final api = NexoraApiClient(tokenStore: TokenStore(secureStorage), httpClient: httpClient);
    final realtime = RealtimeClient(api: api, connect: realtimeConnect);
    final auth = AuthService(api);
    final session = SessionController(api: api, auth: auth, store: store);
    final posts = PostService(api);
    final comments = CommentService(api);
    final reactions = ReactionService(api);
    // Both take the store so the inbox and Activity have something to show offline.
    final messages = MessageService(api, store, () => session.profileCacheOwner,
        () => session.status == AuthStatus.signedIn && session.isValidated);
    final notifications = NotificationService(api, store, () => session.profileCacheOwner);
    final outbox = Outbox(
      store: store,
      posts: posts,
      comments: comments,
      reactions: reactions,
      messages: messages,
      sessionGeneration: () => api.sessionGeneration,
      credentialEpoch: () => api.credentialEpoch,
      messageOwner: () => session.profileCacheOwner,
      messageCanDispatch: () => session.status == AuthStatus.signedIn && session.isValidated,
    );
    final presence =
        PresenceService(messages: messages, realtime: realtime, heartbeat: presenceHeartbeat);
    final push = PushService(api: api, platform: pushPlatform,
        viewerId: () => session.status == AuthStatus.signedIn && session.isValidated
            ? session.profileCacheOwner : null);
    final network = NetworkStatus();
    final settings = SettingsController(store);
    final dataSaver = DataSaver(settings: settings, network: network);
    // The locale the app is showing, which is the person's choice when they made one.
    final analytics = AnalyticsService(
      api: api,
      store: store,
      network: network,
      viewerId: () => session.status == AuthStatus.signedIn && session.isValidated
          ? session.profileCacheOwner : null,
      locale: () => (settings.locale ?? WidgetsBinding.instance.platformDispatcher.locale).toLanguageTag(),
      timers: analyticsTimers,
    );
    final badges = BadgeCounts(messages: messages, notifications: notifications,
        identity: () => (
          owner: session.status == AuthStatus.signedIn && session.isValidated ? session.profileCacheOwner : null,
          session: api.sessionGeneration,
        ),
        scopeChanges: api.credentialEpochChanges);
    final translation = TranslationService(api);
    // Unregistered while the session can still authenticate the request.
    session.beforeSignOut = push.unregister;

    // The socket follows the session rather than being started by whichever screen needs it first.
    // Wired here because this is the only place that can see both, and because a screen-owned socket
    // reconnects on every navigation.
    var badgeOwner = session.me?.userId;
    ({String actor, int generation})? pushSession;
    ({String actor, int generation})? analyticsSession;
    session.addListener(() {
      push.retireIfScopeChanged();
      analytics.retireIfScopeChanged();
      badges.retireIfScopeChanged();
      final nextBadgeOwner = session.me?.userId;
      if (badgeOwner != null && nextBadgeOwner != null && badgeOwner != nextBadgeOwner) {
        // A direct replacement also retires the previous account's queue,
        // even if the session never went through the signed-out status.
        outbox.clear();
        unawaited(store.clearCachedProfiles());
        unawaited(store.clearCachedPrivatePages());
        badges.reset();
      }
      // Preserve the known queue owner across transient unreachable status;
      // a later validation may resolve to a different account.
      if (nextBadgeOwner != null || session.status == AuthStatus.signedOut) {
        badgeOwner = nextBadgeOwner;
      }
      if (session.status == AuthStatus.signedIn) {
        realtime.start();
        // The HTTP presence heartbeat, which stands in for the socket's ping whenever the socket is down.
        presence.setSignedIn(true);
        // Once per sign-in, not on every profile refresh, and not awaited. `prompt: false` — this only
        // re-registers a device whose owner already allowed notifications. The OS permission prompt is
        // shown from onboarding's notifications step or Settings, *after* the app has said what it will
        // send; a cold prompt at sign-in is the one most people refuse, and a refusal is permanent on iOS.
        final pushOwner = session.isValidated ? session.profileCacheOwner : null;
        if (pushOwner != null) {
          final currentPushSession = (actor: pushOwner, generation: api.sessionGeneration);
          if (pushSession != currentPushSession) {
            pushSession = currentPushSession;
            push.register(prompt: false);
          }
          if (analyticsSession != currentPushSession) {
            analyticsSession = currentPushSession;
            analytics.onSignedIn();
          }
        } else {
          pushSession = null;
          analyticsSession = null;
        }
        // Anything composed offline goes out as soon as there is a validated session. Deliberately not
        // awaited: a queued post must not delay the first frame of the feed.
        outbox.drain();
      } else {
        pushSession = null;
        analyticsSession = null;
        realtime.stop();
        presence.setSignedIn(false);
        // Only on a real sign-out. `unreachable` also lands here in status terms but must keep the queue:
        // a person whose session could not be validated has not signed out, and discarding what they wrote
        // would be the exact loss this queue exists to prevent.
        if (session.status == AuthStatus.signedOut) {
          outbox.clear();
          badges.reset();
          analytics.onSignedOut();
          translation.clear();
        }
      }
    });

    // Draining on the connectivity edge is what turns the queue from a graveyard into an outbox. Two
    // signals feed one [NetworkStatus]: the API client's reachability (a request succeeded or failed) and
    // the device's interfaces (connectivity_plus). The API callback is claimed here and nowhere else — the
    // shell used to overwrite it for its banner, which silently unhooked this drain.
    api.onReachabilityChanged = network.reportApi;
    var wasOnline = network.isOnline;
    network.addListener(() {
      final online = network.isOnline;
      if (online && !wasOnline && session.status == AuthStatus.signedIn) outbox.drain();
      // Queued analytics go on the same edge, signed in or not (strictly-necessary events need no session).
      if (online && !wasOnline) analytics.flush();
      wasOnline = online;
    });
    final source = connectivity ?? PlatformConnectivity();
    final connectivitySubscription = source.changes.listen(network.reportDevice);
    // The interface type, where the source knows it: data saver's "on mobile data" and the analytics
    // `isMetered` both read it. Unsubscribed with the connectivity stream's own lifetime, which is the app's.
    if (source is NetworkKindSource) {
      final kinds = source as NetworkKindSource;
      kinds.currentKind().then(network.reportKind, onError: (Object _) {});
      kinds.kinds.listen(network.reportKind, onError: (Object _) {});
    }
    // An interface coming back is only a hint. Probe the API so the banner reflects Nexora actually
    // answering, and drain in the same breath — the drain is itself a request, so on success it also
    // flips reachability, and on a captive portal it fails harmlessly and leaves everything queued.
    final regainedSubscription = network.deviceRegained.listen((_) {
      api.probe().ignore();
      if (session.status == AuthStatus.signedIn) outbox.drain();
    });

    return Services._(
      api: api,
      realtime: realtime,
      store: store,
      auth: auth,
      session: session,
      settings: settings,
      config: ConfigService(api),
      feed: FeedService(api),
      posts: posts,
      outbox: outbox,
      comments: comments,
      reactions: reactions,
      social: SocialService(api, store),
      invites: InviteService(api),
      profiles: ProfileService(api, store, () => session.profileCacheOwner),
      notifications: notifications,
      messages: messages,
      media: MediaService(api),
      stories: StoryService(api, store, () => session.profileCacheOwner),
      communities: CommunityService(api),
      events: EventService(api),
      pages: PageService(api),
      discovery: DiscoveryService(api, store, () => session.profileCacheOwner),
      bookmarks: BookmarkService(api),
      account: AccountService(api),
      moderation: ModerationService(api),
      analytics: analytics,
      push: push,
      providers: providers,
      network: network,
      dataSaver: dataSaver,
      badges: badges,
      presence: presence,
      translation: translation,
      connectivitySubscription: connectivitySubscription,
      regainedSubscription: regainedSubscription,
    );
  }

  void dispose() {
    _connectivitySubscription.cancel();
    _regainedSubscription.cancel();
    dataSaver.dispose();
    network.dispose();
    badges.dispose();
    presence.dispose();
    analytics.dispose();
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

  /// A lookup, not a dependency. The container is created once and never replaced, so there is nothing to
  /// rebuild on — and a *dependency* may not be taken in `initState`, which is exactly where most screens
  /// start their first load. `dependOn…` there is a debug-mode assertion failure on every such screen.
  static Services of(BuildContext context) {
    final scope = context.getInheritedWidgetOfExactType<NexoraScope>();
    assert(scope != null, 'NexoraScope is missing from the widget tree.');
    return scope!.services;
  }

  @override
  bool updateShouldNotify(NexoraScope oldWidget) => oldWidget.services != services;
}
