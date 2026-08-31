import 'package:flutter/material.dart';

import '../../models/conversation.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// The messaging inbox. Rows are hydrated from `GET /conversations`; opening a thread is a follow-up
/// piece of work (the API's message history endpoints exist), so tapping a row explains that rather
/// than pretending to open a conversation that is not built.
class MessagesScreen extends StatefulWidget {
  const MessagesScreen({super.key});

  @override
  State<MessagesScreen> createState() => _MessagesScreenState();
}

class _MessagesScreenState extends State<MessagesScreen> {
  final List<Conversation> _items = [];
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
      final items = await NexoraScope.of(context).conversations.inbox(limit: 40);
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

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Messages')),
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
                  title: 'No conversations yet',
                  message: 'Your direct and group conversations will appear here.',
                  icon: Icons.forum_outlined,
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

  Widget _tile(Conversation c) {
    final colors = context.colors;
    return ListTile(
      leading: Avatar(label: c.displayTitle, seed: c.id, size: 44),
      title: Row(
        children: [
          Expanded(
            child: Text(
              c.displayTitle,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontWeight: c.hasUnread ? FontWeight.w700 : FontWeight.w500),
            ),
          ),
          if (c.lastMessageAt != null)
            Text(relativeTime(c.lastMessageAt), style: TextStyle(color: colors.textSubtle, fontSize: 12)),
        ],
      ),
      subtitle: Text(
        c.lastMessagePreview ?? 'No messages yet',
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(color: c.hasUnread ? colors.text : colors.textMuted),
      ),
      trailing: c.hasUnread
          ? Container(
              padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
              decoration: BoxDecoration(color: colors.accent, borderRadius: BorderRadius.circular(999)),
              child: Text(
                c.unreadCapped ? '99+' : '${c.unreadCount}',
                style: TextStyle(color: colors.textOnAccent, fontSize: 11, fontWeight: FontWeight.w600),
              ),
            )
          : null,
      onTap: () {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Opening conversations is coming soon on mobile.')),
        );
      },
    );
  }
}
