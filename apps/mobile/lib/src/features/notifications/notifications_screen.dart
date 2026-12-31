import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/event.dart';
import '../../models/notification.dart';
import '../../models/user_summary.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/l10n_format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// Activity.
///
/// Two things changed here from the first version, and both were the difference between a list and a
/// working surface:
///
///  - **Rows are tappable.** Each notification carries a `targetType` and `targetId`, so it can route to
///    the post, profile or conversation it is about. Before, the tray was a dead end.
///  - **Actor ids are resolved to names.** The API deliberately sends bare ids (a stored name goes
///    stale), so the copy read "Someone reacted to your post" for every row. One batch call to
///    `/users/summaries` fixes that — and an id the viewer may not see is *absent* from the answer, which
///    is why the fallback wording still has to exist.
class NotificationsScreen extends StatefulWidget {
  const NotificationsScreen({super.key});

  @override
  State<NotificationsScreen> createState() => _NotificationsScreenState();
}

class _NotificationsScreenState extends State<NotificationsScreen> {
  List<AppNotification> _items = const [];
  Map<String, UserSummary> _actors = const {};

  /// For `EVENT_DISCUSSION` rows: event titles by event id and group sizes by group id. Missing entries fall
  /// back to the generic "posted in an event you host".
  EventDiscussionLabels _discussions = EventDiscussionLabels.empty;
  Object? _error;
  bool _loading = true;
  String _tab = 'ALL';

  /// True while showing the cached copy because the list could not be fetched.
  bool _offlineCopy = false;

  late final Services _services;
  late int _scopeSession;
  String? _scopeViewer;
  StreamSubscription<void>? _scopeChanges;
  int _loadGeneration = 0;
  String? _nextCursor;
  bool _continuationRetired = false;
  bool _loadingMore = false;
  bool _markingAll = false;
  final _markingRead = <String>{};
  final _confirmedRead = <String>{};

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scopeSession = _services.api.sessionGeneration;
    _scopeViewer = _services.session.profileCacheOwner;
    _services.session.addListener(_onScopeChanged);
    _scopeChanges = _services.api.credentialEpochChanges.listen(
      (_) => _onScopeChanged(),
    );
    _load();
  }

  @override
  void dispose() {
    _scopeChanges?.cancel();
    _services.session.removeListener(_onScopeChanged);
    super.dispose();
  }

  bool get _ownsScope =>
      _scopeViewer != null &&
      _scopeViewer == _services.session.profileCacheOwner &&
      _scopeSession == _services.api.sessionGeneration;

  void _onScopeChanged() {
    if (!mounted) return;
    final session = _services.api.sessionGeneration;
    final viewer = _services.session.profileCacheOwner;
    if (_scopeSession == session && _scopeViewer == viewer) return;
    _scopeSession = session;
    _scopeViewer = viewer;
    _loadGeneration++;
    setState(() {
      _items = const [];
      _actors = const {};
      _discussions = EventDiscussionLabels.empty;
      _tab = 'ALL';
      _offlineCopy = false;
      _error = null;
      _loading = true;
      _nextCursor = null;
      _continuationRetired = false;
      _loadingMore = false;
      _markingAll = false;
      _markingRead.clear();
      _confirmedRead.clear();
    });
    if (viewer != null) _load();
  }

  Future<void> _load() async {
    if (!mounted || !_ownsScope || (_continuationRetired && _loadingMore)) {
      return;
    }
    final recovering = _continuationRetired;
    final generation = ++_loadGeneration;
    final tab = _tab;
    bool current() =>
        mounted && _ownsScope && generation == _loadGeneration && tab == _tab;
    setState(() {
      _loading = !recovering;
      _error = null;
      _nextCursor = null;
      _loadingMore = recovering;
    });
    final services = _services;
    try {
      final page = await services.notifications.readPage(
        limit: 40,
        tab: tab,
        cursorPaging: true,
        allowLegacyFirstPage: !recovering,
      );
      if (!current()) return;
      final items = page.items;
      final actorIds = items.map((n) => n.actorId).whereType<String>();
      final (actors, discussions) = await (
        services.profiles.summaries(actorIds),
        EventDiscussionLabels.load(items, services),
      ).wait;
      if (!current()) return;
      // Cache the exact ALL page with its own actors, never whichever response
      // happened to finish last while this hydration was in flight.
      if (tab == 'ALL') services.notifications.remember(page, actors).ignore();
      setState(() {
        _items = items.map(_confirmedReadItem).toList();
        _nextCursor = page.nextCursor;
        _continuationRetired = false;
        _loadingMore = false;
        _actors = actors;
        _discussions = discussions;
        _loading = false;
        _offlineCopy = false;
      });
    } catch (error) {
      if (!mounted || !current()) return;
      if (recovering) {
        // A failed restart is neither a new page nor exhaustion. Keep the
        // last visible rows and the same explicit restart action, except
        // a definitive read denial retires those rows as well.
        setState(() {
          _loadingMore = false;
          if (error is ApiException &&
              const [401, 403, 404].contains(error.status)) {
            _items = const [];
            _actors = const {};
            _discussions = EventDiscussionLabels.empty;
            _error = error;
          }
        });
        showMessage(context, describeError(error), isError: true);
        return;
      }
      if (error is ApiException && error.isNetwork && tab == 'ALL') {
        final cached = await services.notifications.cached();
        if (!current()) return;
        if (cached != null && cached.items.isNotEmpty) {
          setState(() {
            _items = cached.items.map(_confirmedReadItem).toList();
            _actors = cached.actors;
            _discussions = EventDiscussionLabels.empty;
            _offlineCopy = true;
            _loading = false;
          });
          return;
        }
      }
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _loadMore() async {
    final cursor = _nextCursor;
    if (!mounted ||
        !_ownsScope ||
        _loadingMore ||
        cursor == null ||
        _offlineCopy) {
      return;
    }
    final generation = _loadGeneration;
    final tab = _tab;
    bool current() =>
        mounted && _ownsScope && generation == _loadGeneration && tab == _tab;
    setState(() => _loadingMore = true);
    var pageReceived = false;
    try {
      final page = await _services.notifications.readPage(
        limit: 40,
        tab: tab,
        cursorPaging: true,
        cursor: cursor,
      );
      pageReceived = true;
      if (!current()) return;
      if (page.nextCursor == cursor) {
        throw const FormatException('Activity cursor did not advance.');
      }
      final (actors, discussions) = await (
        _services.profiles.summaries(
          page.items.map((n) => n.actorId).whereType<String>(),
        ),
        EventDiscussionLabels.load(page.items, _services),
      ).wait;
      if (!current()) return;
      setState(() {
        final known = _items.map((item) => item.id).toSet();
        _items = [
          ..._items,
          ...page.items
              .where((item) => known.add(item.id))
              .map(_confirmedReadItem),
        ];
        _actors = {..._actors, ...actors};
        _discussions = EventDiscussionLabels(
          titles: {..._discussions.titles, ...discussions.titles},
          actorCounts: {
            ..._discussions.actorCounts,
            ...discussions.actorCounts,
          },
        );
        _nextCursor = page.nextCursor;
      });
    } catch (error) {
      if (!mounted || !current()) return;
      if (!pageReceived &&
          error is ApiException &&
          error.status == 400 &&
          error.code == 'INVALID_CURSOR') {
        // This exact signed position is permanently retired. Do not retry
        // it, clear the earlier rows, or treat rejection as the list's end.
        setState(() {
          _nextCursor = null;
          _continuationRetired = true;
        });
      } else {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (current()) setState(() => _loadingMore = false);
    }
  }

  Future<void> _markAllRead() async {
    if (!_ownsScope || _markingAll) return;
    final session = _scopeSession;
    final viewer = _scopeViewer;
    bool current() =>
        mounted &&
        _ownsScope &&
        session == _scopeSession &&
        viewer == _scopeViewer;
    setState(() => _markingAll = true);
    try {
      final services = _services;
      await services.notifications.markAllRead();
      if (!current()) return;
      // The exact mark-all receipt is the only authority to clear the old
      // badge. Refresh now for arrivals after that request.
      services.badges.clearActivity();
      services.badges.refresh().ignore();
      await _load();
    } catch (error) {
      if (mounted && current()) {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (current()) setState(() => _markingAll = false);
    }
  }

  AppNotification _confirmedReadItem(AppNotification item) =>
      !item.read && _confirmedRead.contains(item.id)
      ? AppNotification(
          id: item.id,
          category: item.category,
          actorId: item.actorId,
          groupId: item.groupId,
          targetType: item.targetType,
          targetId: item.targetId,
          read: true,
          createdAt: item.createdAt,
        )
      : item;

  Future<void> _markReadConfirmed(AppNotification notification) async {
    if (!_ownsScope || !_markingRead.add(notification.id)) return;
    final session = _scopeSession;
    final viewer = _scopeViewer;
    bool current() =>
        mounted &&
        _ownsScope &&
        session == _scopeSession &&
        viewer == _scopeViewer;
    try {
      await _services.notifications.markRead(notification.id);
      if (!current()) return;
      setState(() {
        _confirmedRead.add(notification.id);
        _items = _items.map(_confirmedReadItem).toList();
      });
      _services.badges.refreshAfterActivityMutation().ignore();
    } catch (_) {
      // The item can still open; without an exact receipt it remains unread.
    } finally {
      if (current()) _markingRead.remove(notification.id);
    }
  }

  Future<void> _open(AppNotification notification) async {
    if (!_ownsScope) return;
    final services = _services;
    if (!notification.read) _markReadConfirmed(notification).ignore();
    services.analytics.record(
      'notification_opened',
      properties: {
        'notificationId': notification.id,
        'category': notification.category,
        'channel': 'in_app',
      },
    );

    final route = _routeFor(notification);
    if (route != null && mounted) context.push(route);
  }

  /// Where a notification leads.
  ///
  /// Returns null when there is nowhere honest to go — a security alert has no target object, and pushing
  /// an arbitrary screen would be worse than the row simply marking itself read.
  String? _routeFor(AppNotification notification) {
    final targetId = notification.targetId;
    // A pending friend or follow decision belongs to the current recipient's
    // own requests tray, regardless of its USER target.
    if (notification.category == 'FRIEND_REQUEST' ||
        notification.category == 'FOLLOW_REQUEST') {
      return '/requests';
    }
    // An invitation is the recipient's decision, not permission to inspect a
    // private community. Open the viewer's own invitation tray first.
    if (notification.category == 'COMMUNITY_INVITE') {
      return '/communities/invites';
    }
    if (notification.category == 'MESSAGE_REQUEST_ACCEPTED') {
      return notification.targetType == 'CONVERSATION' &&
              targetId != null &&
              targetId.isNotEmpty
          ? '/messages/${Uri.encodeComponent(targetId)}'
          : '/messages';
    }
    // Somebody joined through the viewer's invite link: the new account's profile. The server sends it as
    // both actor and `USER` target; decided by category first so it does not depend on the target type.
    if (notification.category == 'INVITE_ACCEPTED') {
      final userId = targetId ?? notification.actorId;
      return userId == null ? null : '/u/${Uri.encodeComponent(userId)}';
    }
    // Somebody posted in an event the viewer hosts: the event, scrolled to its discussion.
    if (notification.category == 'EVENT_DISCUSSION') {
      return notification.targetType == 'EVENT' && targetId != null
          ? '/e/${Uri.encodeComponent(targetId)}?focus=discussion'
          : null;
    }
    switch (notification.targetType) {
      case 'POST':
        return targetId == null ? null : '/p/$targetId';
      case 'COMMENT':
        // A comment id is not addressable on its own; the thread it belongs to is not carried here, so
        // the post is the closest honest destination when it is known.
        return targetId == null ? null : '/p/$targetId';
      case 'USER':
        return targetId == null ? null : '/u/$targetId';
      case 'CONVERSATION':
        return targetId == null ? null : '/messages/$targetId';
      case 'COMMUNITY':
        return targetId == null ? null : '/c/$targetId';
      case 'EVENT':
        return targetId == null ? null : '/e/$targetId';
      default:
        switch (notification.category) {
          case 'FOLLOW':
          case 'FRIEND_ACCEPTED':
            return notification.actorId == null
                ? null
                : '/u/${notification.actorId}';
          case 'SECURITY_ALERT':
            return '/settings/security';
          case 'DATA_REQUEST_READY':
            // The data screen, never the archive itself: the download link is minted there after a
            // password check, as the server's own notification path (`/settings/account`) intends.
            return '/settings/data';
          default:
            return null;
        }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final unread = _ownsScope && _items.any((item) => !item.read);
    final generation = _loadGeneration;
    final tab = _tab;

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.navActivity),
        actions: [
          if (unread)
            TextButton(
              onPressed: _markingAll ? null : _markAllRead,
              child: Text(l10n.notificationsMarkAllRead),
            ),
        ],
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(44),
          child: Container(
            alignment: AlignmentDirectional.centerStart,
            padding: const EdgeInsets.symmetric(
              horizontal: Space.x12,
              vertical: Space.x6,
            ),
            child: SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  for (final tab in [
                    ('ALL', l10n.reactionsAll),
                    ('MENTIONS', l10n.notificationsTabMentions),
                    ('REQUESTS', l10n.notificationsTabRequests),
                    ('SECURITY', l10n.notificationsTabSecurity),
                  ])
                    Padding(
                      padding: const EdgeInsetsDirectional.only(end: Space.x6),
                      child: ChoiceChip(
                        label: Text(
                          tab.$2,
                          style: const TextStyle(fontSize: 12),
                        ),
                        selected: _tab == tab.$1,
                        onSelected: (_) {
                          if (_tab == tab.$1) return;
                          setState(() {
                            _tab = tab.$1;
                            _items = const [];
                            _actors = const {};
                            _discussions = EventDiscussionLabels.empty;
                            _offlineCopy = false;
                            _continuationRetired = false;
                          });
                          _load();
                        },
                        side: BorderSide(color: colors.border),
                        visualDensity: VisualDensity.compact,
                      ),
                    ),
                ],
              ),
            ),
          ),
        ),
      ),
      body: !_ownsScope || _loading
          ? const SkeletonFeed(rows: 6)
          : _error != null
          ? ErrorStateView(error: _error!, onRetry: _load)
          : _items.isEmpty && _nextCursor == null && !_continuationRetired
          ? EmptyStateView(
              title: l10n.emptyNotificationsTitle,
              message: l10n.emptyNotificationsBody,
              icon: Icons.notifications_none,
            )
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView.builder(
                itemCount:
                    _items.length +
                    (_offlineCopy ? 1 : 0) +
                    (_nextCursor != null || _continuationRetired ? 1 : 0),
                itemBuilder: (context, index) {
                  if (_offlineCopy) {
                    if (index == 0) {
                      return NoticeBanner(
                        key: const Key('activity-offline-copy'),
                        message: l10n.notificationsOfflineCopy,
                        icon: Icons.cloud_off_outlined,
                        onAction: _load,
                        actionLabel: l10n.actionRetry,
                      );
                    }
                    index -= 1;
                  }
                  if (index == _items.length) {
                    if (_continuationRetired) {
                      return Padding(
                        padding: const EdgeInsets.all(Space.x12),
                        child: Column(
                          children: [
                            Text(
                              l10n.notificationsContinuationExpired,
                              textAlign: TextAlign.center,
                            ),
                            const SizedBox(height: Space.x8),
                            if (_loadingMore)
                              const CircularProgressIndicator()
                            else
                              OutlinedButton(
                                key: const Key('activity-reload-first'),
                                onPressed: () {
                                  if (mounted &&
                                      _ownsScope &&
                                      _continuationRetired &&
                                      generation == _loadGeneration &&
                                      tab == _tab) {
                                    _load();
                                  }
                                },
                                child: Text(l10n.notificationsReloadFromStart),
                              ),
                          ],
                        ),
                      );
                    }
                    return Center(
                      child: _loadingMore
                          ? const CircularProgressIndicator()
                          : OutlinedButton(
                              key: const Key('activity-load-more'),
                              onPressed: () {
                                if (mounted &&
                                    _ownsScope &&
                                    generation == _loadGeneration &&
                                    tab == _tab) {
                                  _loadMore();
                                }
                              },
                              child: Text(l10n.ownListLoadMore),
                            ),
                    );
                  }
                  final notification = _items[index];
                  return _NotificationRow(
                    notification: notification,
                    actor: notification.actorId == null
                        ? null
                        : _actors[notification.actorId!],
                    hasRoute: _routeFor(notification) != null,
                    discussions: _discussions,
                    onTap: () => _open(notification),
                  );
                },
              ),
            ),
    );
  }
}

class _NotificationRow extends StatelessWidget {
  const _NotificationRow({
    required this.notification,
    required this.actor,
    required this.hasRoute,
    required this.onTap,
    this.discussions = EventDiscussionLabels.empty,
  });

  final AppNotification notification;
  final UserSummary? actor;
  final bool hasRoute;
  final EventDiscussionLabels discussions;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    final name = actor?.title ?? l10n.notificationsSomeone;
    final (icon, text) = _describe(l10n, name);

    return InkWell(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(
          horizontal: Space.x16,
          vertical: Space.x12,
        ),
        decoration: BoxDecoration(
          // An unread row is tinted rather than dotted: the tint survives at any text size and does not
          // need a separate legend.
          color: notification.read ? null : colors.accentSubtle,
          border: Border(bottom: BorderSide(color: colors.border)),
        ),
        child: Row(
          children: [
            if (actor != null)
              Avatar(label: actor!.title, seed: actor!.userId, size: 36)
            else
              Container(
                width: 36,
                height: 36,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: colors.surfaceSunken,
                  shape: BoxShape.circle,
                ),
                child: Icon(icon, size: 17, color: colors.textMuted),
              ),
            const SizedBox(width: Space.x12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    text,
                    style: const TextStyle(fontSize: 14, height: 1.35),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    relativeTimeOf(context, notification.createdAt),
                    style: TextStyle(color: colors.textSubtle, fontSize: 11),
                  ),
                ],
              ),
            ),
            if (hasRoute)
              Icon(Icons.chevron_right, size: 18, color: colors.textSubtle),
          ],
        ),
      ),
    );
  }

  /// Copy per category.
  ///
  /// Written from the category rather than fetched as a prepared sentence, because the server sends
  /// structured data and the wording is a client concern — which is also what makes it translatable.
  (IconData, String) _describe(L10n l10n, String name) {
    switch (notification.category) {
      case 'FOLLOW':
        return (Icons.person_add_alt, l10n.notificationFollow(name));
      case 'FOLLOW_REQUEST':
        return (Icons.person_add_alt_1, l10n.notificationFollowRequest(name));
      case 'FRIEND_REQUEST':
        return (Icons.person_add_alt_1, l10n.notificationFriendRequest(name));
      case 'FRIEND_ACCEPTED':
        return (
          Icons.people_alt_outlined,
          l10n.notificationFriendAccepted(name),
        );
      case 'REACTION':
        return (Icons.thumb_up_alt_outlined, l10n.notificationReaction(name));
      case 'COMMENT':
        return (Icons.mode_comment_outlined, l10n.notificationComment(name));
      case 'REPLY':
        return (Icons.reply, l10n.notificationReply(name));
      case 'MENTION':
        return (Icons.alternate_email, l10n.notificationMention(name));
      case 'TAG':
        return (Icons.local_offer_outlined, l10n.notificationTag(name));
      case 'REPOST':
        return (Icons.repeat, l10n.notificationRepost(name));
      case 'MESSAGE':
        return (Icons.forum_outlined, l10n.notificationMessage(name));
      case 'MESSAGE_REQUEST_ACCEPTED':
        return (
          Icons.forum_outlined,
          l10n.notificationMessageRequestAccepted(name),
        );
      case 'GROUP_INVITE':
      case 'COMMUNITY_INVITE':
        return (Icons.groups_outlined, l10n.notificationCommunityInvite(name));
      case 'EVENT_REMINDER':
        return (Icons.event_outlined, l10n.notificationEventReminder);
      case 'EVENT_INVITE':
        return (
          Icons.event_available_outlined,
          l10n.notificationEventInvite(name),
        );
      case 'PAGE_ACTIVITY':
        return (Icons.flag_outlined, l10n.notificationPageActivity);
      case 'CREATOR_UPDATE':
        return (Icons.campaign_outlined, l10n.notificationCreatorUpdate(name));
      case 'SECURITY_ALERT':
        return (Icons.security, l10n.notificationSecurity);
      case 'MODERATION':
        return (Icons.gavel_outlined, l10n.notificationModeration);
      case 'DATA_REQUEST_READY':
        return (Icons.download_outlined, l10n.notificationDataRequestReady);
      case 'INVITE_ACCEPTED':
        return (
          Icons.celebration_outlined,
          l10n.notificationInviteAccepted(name),
        );
      case 'EVENT_DISCUSSION':
        return (
          Icons.forum_outlined,
          discussions.describe(l10n, notification, name),
        );
      case 'COMMUNITY_POST_REMOVED':
        // No actor by design: the community's moderators as a group, never one of them (V1078).
        return (Icons.gavel_outlined, l10n.notificationCommunityPostRemoved);
      default:
        // Unrecognised categories are shown rather than dropped: the server may add one before the app
        // knows about it, and a silently hidden notification is worse than a generic line.
        return (Icons.notifications_none, l10n.notificationGeneric);
    }
  }
}

/// What `EVENT_DISCUSSION` rows need beyond the actor's name: the event's title ("Priya posted in Board game
/// night") and the group's size ("Priya and 4 others posted in …").
///
/// The row stores ids only (a stored title would drift), so the title is read through the gated event endpoint:
/// an event this viewer can no longer see has no title here and the row falls back to generic copy. Fetched
/// once per distinct event and group; every failure is absorbed, because this decorates rows and must never
/// cost the list.
class EventDiscussionLabels {
  const EventDiscussionLabels({
    this.titles = const {},
    this.actorCounts = const {},
  });

  static const empty = EventDiscussionLabels();

  final Map<String, String> titles;
  final Map<String, int> actorCounts;

  static Future<EventDiscussionLabels> load(
    List<AppNotification> items,
    Services services,
  ) async {
    final rows = items.where(
      (n) => n.category == 'EVENT_DISCUSSION' && n.targetType == 'EVENT',
    );
    final eventIds = rows.map((n) => n.targetId).whereType<String>().toSet();
    final groupIds = rows.map((n) => n.groupId).whereType<String>().toSet();
    if (eventIds.isEmpty && groupIds.isEmpty) return empty;
    final (events, counts) = await (
      Future.wait(
        eventIds.map(
          (id) => services.events
              .byId(id)
              .then<Object?>((e) => e, onError: (_) => null),
        ),
      ),
      Future.wait(
        groupIds.map(
          (id) async => (id, await services.notifications.groupActorCount(id)),
        ),
      ),
    ).wait;
    return EventDiscussionLabels(
      titles: {
        for (final event in events.whereType<Event>())
          if (event.title.trim().isNotEmpty) event.id: event.title.trim(),
      },
      actorCounts: {for (final (id, count) in counts) id: ?count},
    );
  }

  /// The row's sentence. Pure, so it is tested without a widget tree.
  String describe(L10n l10n, AppNotification notification, String name) {
    final title = notification.targetId == null
        ? null
        : titles[notification.targetId];
    if (title == null) return l10n.notificationEventDiscussion(name);
    final count = notification.groupId == null
        ? null
        : actorCounts[notification.groupId];
    final others = count == null ? 0 : count - 1;
    return others > 0
        ? l10n.notificationEventDiscussionGrouped(others, name, title)
        : l10n.notificationEventDiscussionIn(name, title);
  }
}
