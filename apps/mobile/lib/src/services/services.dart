import 'package:flutter/widgets.dart';

import '../core/api_client.dart';
import '../core/token_store.dart';
import 'auth_service.dart';
import 'conversation_service.dart';
import 'feed_service.dart';
import 'notification_service.dart';
import 'post_service.dart';
import 'session_controller.dart';

/// The app's dependencies, constructed once at startup and passed down through [NexoraScope].
///
/// Hand-wired rather than reached for a service-locator package: there are few enough of these that a
/// container is clearer than a global registry, and it keeps construction order — and therefore the
/// single `onAuthLost` wiring — in one visible place.
class Services {
  Services._({
    required this.api,
    required this.auth,
    required this.session,
    required this.feed,
    required this.posts,
    required this.notifications,
    required this.conversations,
  });

  final NexoraApiClient api;
  final AuthService auth;
  final SessionController session;
  final FeedService feed;
  final PostService posts;
  final NotificationService notifications;
  final ConversationService conversations;

  factory Services.create() {
    final api = NexoraApiClient(tokenStore: TokenStore());
    final auth = AuthService(api);
    final session = SessionController(api: api, auth: auth);
    return Services._(
      api: api,
      auth: auth,
      session: session,
      feed: FeedService(api),
      posts: PostService(api),
      notifications: NotificationService(api),
      conversations: ConversationService(api),
    );
  }

  void dispose() {
    session.dispose();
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
