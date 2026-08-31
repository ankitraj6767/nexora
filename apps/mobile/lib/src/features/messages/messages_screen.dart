import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/realtime_client.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/conversation.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// The inbox.
///
/// Tapping a row now opens the conversation. It previously showed "coming soon" — the endpoints existed
/// the whole time, which made the inbox a list of things you could see but not read.
class MessagesScreen extends StatefulWidget {
  const MessagesScreen({super.key});

  @override
  State<MessagesScreen> createState() => _MessagesScreenState();
}

class _MessagesScreenState extends State<MessagesScreen> {
  List<Conversation> _conversations = const [];
  Object? _error;
  bool _loading = true;
  int _requestCount = 0;
  StreamSubscription<RealtimeFrame>? _frames;

  @override
  void initState() {
    super.initState();
    _load();
    // A message arriving anywhere reorders the inbox, so the list follows the socket rather than waiting
    // for the user to pull to refresh.
    _frames = NexoraScope.of(context).realtime.frames.listen((frame) {
      if (frame.type == 'MSG') _load(quiet: true);
    });
  }

  @override
  void dispose() {
    _frames?.cancel();
    super.dispose();
  }

  Future<void> _load({bool quiet = false}) async {
    if (!quiet) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    final services = NexoraScope.of(context);
    try {
      final conversations = await services.messages.inbox();
      final requests = await services.messages.requestCount();
      if (!mounted) return;
      setState(() {
        _conversations = conversations;
        _requestCount = requests;
        _loading = false;
        _error = null;
      });
    } catch (error) {
      if (!mounted) return;
      // A quiet refresh that fails leaves the existing list alone rather than replacing readable content
      // with an error.
      if (quiet) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final viewerId = NexoraScope.of(context).session.me?.userId;

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.navMessages),
        actions: [
          IconButton(
            onPressed: () => context.push('/messages/new'),
            icon: const Icon(Icons.add_comment_outlined),
            tooltip: l10n.messagesNewConversation,
          ),
        ],
      ),
      body: _loading
          ? const SkeletonFeed(rows: 5)
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : RefreshIndicator(
                  onRefresh: _load,
                  child: ListView(
                    children: [
                      // The request queue is deliberately prominent rather than tucked behind a filter: a
                      // pending request produces no notification at all, so this row is the only place it
                      // is ever surfaced.
                      if (_requestCount > 0) _requestsRow(context, l10n),
                      if (_conversations.isEmpty)
                        Padding(
                          padding: const EdgeInsets.symmetric(vertical: Space.x48),
                          child: EmptyStateView(
                            title: l10n.emptyMessagesTitle,
                            message: l10n.emptyMessagesBody,
                            icon: Icons.forum_outlined,
                            action: FilledButton(
                              onPressed: () => context.push('/messages/new'),
                              child: Text(l10n.messagesNewConversation),
                            ),
                          ),
                        )
                      else
                        for (final conversation in _conversations)
                          _ConversationRow(conversation: conversation, viewerId: viewerId),
                      const SizedBox(height: Space.x24),
                    ],
                  ),
                ),
    );
  }

  Widget _requestsRow(BuildContext context, L10n l10n) {
    final colors = context.colors;
    return ListTile(
      onTap: () => context.push('/messages/requests'),
      leading: Container(
        width: 40,
        height: 40,
        alignment: Alignment.center,
        decoration: BoxDecoration(color: colors.accentSubtle, shape: BoxShape.circle),
        child: Icon(Icons.mark_email_unread_outlined, size: 18, color: colors.accent),
      ),
      title: Text(l10n.messagesRequests, style: const TextStyle(fontWeight: FontWeight.w600)),
      subtitle: Text(
        _requestCount == 1 ? '1 person is waiting' : '$_requestCount people are waiting',
        style: TextStyle(color: colors.textMuted, fontSize: 12),
      ),
      trailing: const Icon(Icons.chevron_right),
    );
  }
}

class _ConversationRow extends StatelessWidget {
  const _ConversationRow({required this.conversation, required this.viewerId});

  final Conversation conversation;
  final String? viewerId;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final title = conversation.displayTitle(viewerId: viewerId);
    final unread = conversation.hasUnread;
    final preview = conversation.lastMessage;

    return ListTile(
      onTap: () => context.push('/messages/${conversation.id}'),
      leading: conversation.isGroup
          ? Container(
              width: 40,
              height: 40,
              alignment: Alignment.center,
              decoration: BoxDecoration(color: colors.surfaceSunken, shape: BoxShape.circle),
              child: Icon(Icons.groups_outlined, size: 20, color: colors.textMuted),
            )
          : Avatar(label: title, seed: conversation.counterpart(viewerId: viewerId ?? '')?.userId ?? conversation.id),
      title: Row(
        children: [
          Expanded(
            child: Text(
              title,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontWeight: unread ? FontWeight.w700 : FontWeight.w600,
                fontSize: 14,
              ),
            ),
          ),
          if (conversation.muted)
            Icon(Icons.volume_off, size: 13, color: colors.textSubtle),
          const SizedBox(width: Space.x6),
          Text(
            relativeTime(conversation.lastMessageAt),
            style: TextStyle(
              color: unread ? colors.accent : colors.textSubtle,
              fontSize: 11,
              fontWeight: unread ? FontWeight.w600 : FontWeight.w400,
            ),
          ),
        ],
      ),
      subtitle: Row(
        children: [
          Expanded(
            child: Text(
              // An unsent message has its body cleared server-side rather than flagged, so there is
              // genuinely nothing to preview — saying so beats an empty line.
              preview == null
                  ? 'No messages yet'
                  : preview.deletedForEveryone
                      ? 'Message removed'
                      : preview.body.isEmpty
                          ? 'Attachment'
                          : preview.body,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                color: unread ? colors.text : colors.textMuted,
                fontSize: 13,
                fontWeight: unread ? FontWeight.w500 : FontWeight.w400,
              ),
            ),
          ),
          if (unread) ...[
            const SizedBox(width: Space.x8),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
              constraints: const BoxConstraints(minWidth: 18),
              decoration: BoxDecoration(
                color: colors.accent,
                borderRadius: BorderRadius.circular(999),
              ),
              child: Text(
                conversation.unreadLabel,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  color: Colors.white,
                  fontSize: 10,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}
