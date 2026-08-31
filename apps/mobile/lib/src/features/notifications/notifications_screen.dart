import 'package:flutter/material.dart';

import '../../models/notification.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../util/format.dart';
import '../../widgets/states.dart';

/// The notifications list. Categories map to an icon and a human sentence; the actor is a bare id in
/// the payload (a stored name would go stale), so the copy stays generic rather than inventing a name.
class NotificationsScreen extends StatefulWidget {
  const NotificationsScreen({super.key});

  @override
  State<NotificationsScreen> createState() => _NotificationsScreenState();
}

class _NotificationsScreenState extends State<NotificationsScreen> {
  final List<AppNotification> _items = [];
  bool _loading = true;
  Object? _error;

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
    try {
      final items = await NexoraScope.of(context).notifications.list(limit: 40);
      if (!mounted) return;
      setState(() {
        _items
          ..clear()
          ..addAll(items);
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e;
        _loading = false;
      });
    }
  }

  Future<void> _markAllRead() async {
    try {
      await NexoraScope.of(context).notifications.markAllRead();
      await _load();
    } catch (_) {
      // Non-fatal.
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Notifications'),
        actions: [
          if (_items.any((n) => !n.read))
            TextButton(onPressed: _markAllRead, child: const Text('Mark all read')),
        ],
      ),
      body: _buildBody(),
    );
  }

  Widget _buildBody() {
    if (_loading) return const LoadingState();
    if (_error != null && _items.isEmpty) {
      return ErrorStateView(error: _error!, onRetry: _load);
    }
    return RefreshIndicator(
      onRefresh: _load,
      child: _items.isEmpty
          ? ListView(
              children: const [
                SizedBox(height: 120),
                EmptyStateView(
                  title: 'No notifications',
                  message: 'When people react, comment or follow you, you\u2019ll see it here.',
                  icon: Icons.notifications_none,
                ),
              ],
            )
          : ListView.separated(
              itemCount: _items.length,
              separatorBuilder: (_, _) => const Divider(height: 1),
              itemBuilder: (context, index) => _tile(_items[index]),
            ),
    );
  }

  Widget _tile(AppNotification n) {
    final colors = context.colors;
    return ListTile(
      leading: CircleAvatar(
        backgroundColor: colors.accentSubtle,
        child: Icon(_iconFor(n.category), size: 20, color: colors.accent),
      ),
      title: Text(_labelFor(n.category)),
      subtitle: Text(relativeTime(n.createdAt)),
      trailing: n.read
          ? null
          : Container(
              width: 8,
              height: 8,
              decoration: BoxDecoration(color: colors.accent, shape: BoxShape.circle),
            ),
      tileColor: n.read ? null : colors.accentSubtle.withValues(alpha: 0.35),
    );
  }

  IconData _iconFor(String category) {
    switch (category) {
      case 'FOLLOW':
      case 'FRIEND_REQUEST':
      case 'FRIEND_ACCEPTED':
        return Icons.person_add_alt;
      case 'REACTION':
        return Icons.favorite;
      case 'COMMENT':
      case 'REPLY':
        return Icons.mode_comment_outlined;
      case 'MENTION':
      case 'TAG':
        return Icons.alternate_email;
      case 'MESSAGE':
        return Icons.mail_outline;
      case 'SECURITY_ALERT':
        return Icons.shield_outlined;
      default:
        return Icons.notifications_none;
    }
  }

  String _labelFor(String category) {
    switch (category) {
      case 'FOLLOW':
        return 'Someone started following you';
      case 'FRIEND_REQUEST':
        return 'New friend request';
      case 'FRIEND_ACCEPTED':
        return 'Friend request accepted';
      case 'REACTION':
        return 'Someone reacted to your post';
      case 'COMMENT':
        return 'New comment on your post';
      case 'REPLY':
        return 'Someone replied to you';
      case 'MENTION':
        return 'You were mentioned';
      case 'TAG':
        return 'You were tagged';
      case 'MESSAGE':
        return 'New message';
      case 'SECURITY_ALERT':
        return 'Security alert on your account';
      default:
        return _humanise(category);
    }
  }

  String _humanise(String key) {
    return key
        .toLowerCase()
        .split('_')
        .map((p) => p.isEmpty ? p : '${p[0].toUpperCase()}${p.substring(1)}')
        .join(' ');
  }
}
