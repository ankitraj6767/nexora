import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/notification.dart';
import '../../models/user_summary.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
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
  Object? _error;
  bool _loading = true;
  String _tab = 'ALL';

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    final services = NexoraScope.of(context);
    try {
      final items = await services.notifications.list(limit: 40, tab: _tab);
      final actorIds = items.map((n) => n.actorId).whereType<String>();
      final actors = await services.profiles.summaries(actorIds);
      if (!mounted) return;
      setState(() {
        _items = items;
        _actors = actors;
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _markAllRead() async {
    try {
      await NexoraScope.of(context).notifications.markAllRead();
      await _load();
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _open(AppNotification notification) async {
    final services = NexoraScope.of(context);
    // Marked read on open rather than on render: a notification the user scrolled past has not been
    // dealt with, and clearing it would lose the only pointer to whatever it was about.
    if (!notification.read) {
      services.notifications.markRead(notification.id).ignore();
      setState(() {
        _items = _items
            .map((item) => item.id == notification.id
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
                : item)
            .toList();
      });
    }
    services.analytics.record('notification_opened', properties: {'category': notification.category});

    final route = _routeFor(notification);
    if (route != null && mounted) context.push(route);
  }

  /// Where a notification leads.
  ///
  /// Returns null when there is nowhere honest to go — a security alert has no target object, and pushing
  /// an arbitrary screen would be worse than the row simply marking itself read.
  String? _routeFor(AppNotification notification) {
    final targetId = notification.targetId;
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
          case 'FRIEND_REQUEST':
          case 'FOLLOW_REQUEST':
            return '/requests';
          case 'FOLLOW':
          case 'FRIEND_ACCEPTED':
            return notification.actorId == null ? null : '/u/${notification.actorId}';
          case 'SECURITY_ALERT':
            return '/settings/security';
          default:
            return null;
        }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final unread = _items.any((item) => !item.read);

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.navActivity),
        actions: [
          if (unread)
            TextButton(
              onPressed: _markAllRead,
              child: const Text('Mark all read'),
            ),
        ],
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(44),
          child: Container(
            alignment: Alignment.centerLeft,
            padding: const EdgeInsets.symmetric(horizontal: Space.x12, vertical: Space.x6),
            child: SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  for (final tab in const [
                    ('ALL', 'All'),
                    ('MENTIONS', 'Mentions'),
                    ('REQUESTS', 'Requests'),
                    ('SECURITY', 'Security'),
                  ])
                    Padding(
                      padding: const EdgeInsets.only(right: Space.x6),
                      child: ChoiceChip(
                        label: Text(tab.$2, style: const TextStyle(fontSize: 12)),
                        selected: _tab == tab.$1,
                        onSelected: (_) {
                          setState(() => _tab = tab.$1);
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
      body: _loading
          ? const SkeletonFeed(rows: 6)
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : _items.isEmpty
                  ? EmptyStateView(
                      title: l10n.emptyNotificationsTitle,
                      message: l10n.emptyNotificationsBody,
                      icon: Icons.notifications_none,
                    )
                  : RefreshIndicator(
                      onRefresh: _load,
                      child: ListView.builder(
                        itemCount: _items.length,
                        itemBuilder: (context, index) {
                          final notification = _items[index];
                          return _NotificationRow(
                            notification: notification,
                            actor: notification.actorId == null
                                ? null
                                : _actors[notification.actorId!],
                            hasRoute: _routeFor(notification) != null,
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
  });

  final AppNotification notification;
  final UserSummary? actor;
  final bool hasRoute;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final name = actor?.title ?? 'Someone';
    final (icon, text) = _describe(name);

    return InkWell(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: Space.x16, vertical: Space.x12),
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
                decoration: BoxDecoration(color: colors.surfaceSunken, shape: BoxShape.circle),
                child: Icon(icon, size: 17, color: colors.textMuted),
              ),
            const SizedBox(width: Space.x12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(text, style: const TextStyle(fontSize: 14, height: 1.35)),
                  const SizedBox(height: 2),
                  Text(
                    relativeTime(notification.createdAt),
                    style: TextStyle(color: colors.textSubtle, fontSize: 11),
                  ),
                ],
              ),
            ),
            if (hasRoute) Icon(Icons.chevron_right, size: 18, color: colors.textSubtle),
          ],
        ),
      ),
    );
  }

  /// Copy per category.
  ///
  /// Written from the category rather than fetched as a prepared sentence, because the server sends
  /// structured data and the wording is a client concern — which is also what makes it translatable.
  (IconData, String) _describe(String name) {
    switch (notification.category) {
      case 'FOLLOW':
        return (Icons.person_add_alt, '$name started following you');
      case 'FRIEND_REQUEST':
        return (Icons.person_add_alt_1, '$name sent you a friend request');
      case 'FRIEND_ACCEPTED':
        return (Icons.people_alt_outlined, '$name accepted your friend request');
      case 'REACTION':
        return (Icons.thumb_up_alt_outlined, '$name reacted to your post');
      case 'COMMENT':
        return (Icons.mode_comment_outlined, '$name commented on your post');
      case 'REPLY':
        return (Icons.reply, '$name replied to your comment');
      case 'MENTION':
        return (Icons.alternate_email, '$name mentioned you');
      case 'TAG':
        return (Icons.local_offer_outlined, '$name tagged you');
      case 'REPOST':
        return (Icons.repeat, '$name reposted your post');
      case 'MESSAGE':
        return (Icons.forum_outlined, '$name sent you a message');
      case 'GROUP_INVITE':
      case 'COMMUNITY_INVITE':
        return (Icons.groups_outlined, '$name invited you to a community');
      case 'EVENT_REMINDER':
        return (Icons.event_outlined, 'An event you\u2019re going to is starting soon');
      case 'EVENT_INVITE':
        return (Icons.event_available_outlined, '$name invited you to an event');
      case 'PAGE_ACTIVITY':
        return (Icons.flag_outlined, 'New activity on a page you follow');
      case 'CREATOR_UPDATE':
        return (Icons.campaign_outlined, '$name posted something new');
      case 'SECURITY_ALERT':
        return (Icons.security, 'A security event on your account');
      case 'MODERATION':
        return (Icons.gavel_outlined, 'An update about your content');
      default:
        // Unrecognised categories are shown rather than dropped: the server may add one before the app
        // knows about it, and a silently hidden notification is worse than a generic line.
        return (Icons.notifications_none, 'You have a new notification');
    }
  }
}
