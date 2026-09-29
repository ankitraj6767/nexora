import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../core/realtime_client.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/conversation.dart';
import '../../models/presence.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/l10n_format.dart';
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

  /// Inbox pages are keyed by the oldest conversation's last-message time. A short page is the end.
  static const _pageSize = 30;
  bool _hasMore = false;
  bool _loadingMore = false;

  final _search = TextEditingController();
  String _query = '';

  /// True while showing the cached copy because the inbox could not be fetched.
  bool _offlineCopy = false;

  /// Presence of direct-conversation counterparts, by user id.
  Map<String, Presence> _presence = const {};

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
    _search.dispose();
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
      final conversations = await services.messages.inbox(limit: _pageSize);
      final requests = await services.messages.requestCount();
      if (!mounted) return;
      setState(() {
        // A quiet refresh (a socket frame) replaces only the first page; older pages already loaded stay,
        // so a message arriving does not collapse a list the person has scrolled or searched back through.
        final freshIds = conversations.map((c) => c.id).toSet();
        final older = quiet && _conversations.length > _pageSize
            ? _conversations.where((c) => !freshIds.contains(c.id))
            : const <Conversation>[];
        _conversations = [...conversations, ...older];
        if (!quiet) _hasMore = conversations.length >= _pageSize;
        _requestCount = requests;
        _loading = false;
        _error = null;
        _offlineCopy = false;
      });
      _loadPresence(conversations);
    } catch (error) {
      if (!mounted) return;
      // A quiet refresh that fails leaves the existing list alone rather than replacing readable content
      // with an error.
      if (quiet) return;
      // Offline: the last list fetched online, marked as such, beats an error screen.
      if (error is ApiException && error.isNetwork) {
        final cached = await services.messages.cachedInbox();
        if (!mounted) return;
        if (cached != null && cached.isNotEmpty) {
          setState(() {
            _conversations = cached;
            _hasMore = false;
            _offlineCopy = true;
            _loading = false;
            _error = null;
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

  /// Presence for the other person in each direct conversation, as their own settings allow. One batched
  /// query per load; the dot is simply absent for anyone who does not share it.
  Future<void> _loadPresence(List<Conversation> conversations) async {
    final services = NexoraScope.of(context);
    final viewerId = services.session.me?.userId ?? '';
    final ids = [
      for (final conversation in conversations)
        if (!conversation.isGroup) conversation.counterpart(viewerId: viewerId)?.userId,
    ].whereType<String>();
    try {
      final presence = await services.presence.query(ids);
      if (mounted) setState(() => _presence = presence);
    } catch (_) {
      // Presence is decoration on the inbox; a failure leaves the dots off.
    }
  }

  /// The next page of the inbox, older than anything loaded.
  Future<void> _loadMore() async {
    if (_loadingMore || !_hasMore || _conversations.isEmpty) return;
    final before = _conversations
        .map((c) => c.lastMessageAt ?? c.createdAt)
        .whereType<DateTime>()
        .fold<DateTime?>(null, (oldest, t) => oldest == null || t.isBefore(oldest) ? t : oldest);
    if (before == null) {
      setState(() => _hasMore = false);
      return;
    }
    setState(() => _loadingMore = true);
    try {
      final page = await NexoraScope.of(context).messages.inbox(before: before, limit: _pageSize);
      if (!mounted) return;
      setState(() {
        final known = _conversations.map((c) => c.id).toSet();
        _conversations = [..._conversations, ...page.where((c) => !known.contains(c.id))];
        _hasMore = page.length >= _pageSize;
        _loadingMore = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _loadingMore = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final viewerId = NexoraScope.of(context).session.me?.userId;
    final visible = filterInbox(_conversations, _query, viewerId: viewerId);
    final searching = _query.trim().isNotEmpty;

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.navMessages),
        actions: [
          IconButton(
            key: const Key('message-search-open'),
            onPressed: () => context.push('/messages/search'),
            icon: const Icon(Icons.manage_search),
            tooltip: l10n.messageSearchTitle,
          ),
          IconButton(
            onPressed: () => context.push('/messages/new'),
            icon: const Icon(Icons.add_comment_outlined),
            tooltip: l10n.messagesNewConversation,
          ),
        ],
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(56),
          child: Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(Space.x12, 0, Space.x12, Space.x8),
            child: TextField(
              key: const Key('inbox-search'),
              controller: _search,
              onChanged: (value) => setState(() => _query = value),
              textInputAction: TextInputAction.search,
              decoration: InputDecoration(
                isDense: true,
                prefixIcon: const Icon(Icons.search, size: 20),
                hintText: l10n.messagesSearchHint,
                suffixIcon: searching
                    ? IconButton(
                        onPressed: () => setState(() {
                          _search.clear();
                          _query = '';
                        }),
                        icon: const Icon(Icons.close, size: 18),
                        tooltip: l10n.messagesSearchClear,
                      )
                    : null,
              ),
            ),
          ),
        ),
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
                      if (_offlineCopy)
                        NoticeBanner(
                          key: const Key('inbox-offline-copy'),
                          message: l10n.messagesInboxOfflineCopy,
                          icon: Icons.cloud_off_outlined,
                          onAction: _load,
                          actionLabel: l10n.actionRetry,
                        ),
                      if (_requestCount > 0 && !searching) _requestsRow(context, l10n),
                      if (searching && visible.isEmpty)
                        Padding(
                          padding: const EdgeInsets.symmetric(vertical: Space.x32),
                          child: EmptyStateView(
                            title: l10n.emptySearchNoResults(_query.trim()),
                            // Honest about scope: the filter only sees what has been loaded, and says
                            // so while there is more to load.
                            message: _hasMore ? l10n.messagesSearchOnlyLoaded : l10n.messagesSearchNoMatches,
                            icon: Icons.search_off,
                          ),
                        )
                      else if (_conversations.isEmpty)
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
                        for (final conversation in visible)
                          _ConversationRow(
                            conversation: conversation,
                            viewerId: viewerId,
                            online: !conversation.isGroup &&
                                _presence[conversation.counterpart(viewerId: viewerId ?? '')?.userId]
                                        ?.online ==
                                    true,
                          ),
                      if (_hasMore)
                        Padding(
                          padding: const EdgeInsets.all(Space.x16),
                          child: Center(
                            child: _loadingMore
                                ? const SizedBox(
                                    width: 20,
                                    height: 20,
                                    child: CircularProgressIndicator(strokeWidth: 2),
                                  )
                                : OutlinedButton(
                                    key: const Key('inbox-load-more'),
                                    onPressed: _loadMore,
                                    style: OutlinedButton.styleFrom(minimumSize: const Size(0, 44)),
                                    child: Text(searching ? l10n.messagesSearchOlder : l10n.messagesLoadMore),
                                  ),
                          ),
                        ),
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
        l10n.messagesRequestsWaiting(_requestCount),
        style: TextStyle(color: colors.textMuted, fontSize: 12),
      ),
      trailing: const Icon(Icons.chevron_right),
    );
  }
}

class _ConversationRow extends StatelessWidget {
  const _ConversationRow({required this.conversation, required this.viewerId, this.online = false});

  final Conversation conversation;
  final String? viewerId;

  /// The other person is online and lets the viewer see it.
  final bool online;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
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
          : Semantics(
              label: online ? l10n.presenceOnline : null,
              child: Stack(
                clipBehavior: Clip.none,
                children: [
                  Avatar(
                      label: title,
                      seed: conversation.counterpart(viewerId: viewerId ?? '')?.userId ?? conversation.id),
                  if (online)
                    PositionedDirectional(
                      end: -1,
                      bottom: -1,
                      child: Container(
                        key: const Key('inbox-online-dot'),
                        width: 12,
                        height: 12,
                        decoration: BoxDecoration(
                          color: colors.success,
                          shape: BoxShape.circle,
                          border: Border.all(color: colors.surface, width: 2),
                        ),
                      ),
                    ),
                ],
              ),
            ),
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
            relativeTimeOf(context, conversation.lastMessageAt),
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
                  ? l10n.messagesEmptyTitle
                  : preview.deletedForEveryone
                      ? l10n.messagesRemoved
                      : preview.body.isEmpty
                          ? l10n.messagesAttachment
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

/// The inbox narrowed to [query]: conversation title, any participant's name or handle, or the last
/// message's text. Case-insensitive, and client-side over what is loaded — there is no inbox search
/// endpoint, so the screen pages further back when asked rather than pretending to search the server.
List<Conversation> filterInbox(List<Conversation> conversations, String query, {String? viewerId}) {
  final needle = query.trim().toLowerCase();
  if (needle.isEmpty) return conversations;
  final bare = needle.startsWith('@') ? needle.substring(1) : needle;
  bool matches(String? value) => value != null && value.toLowerCase().contains(bare);
  return conversations.where((conversation) {
    if (matches(conversation.displayTitle(viewerId: viewerId)) || matches(conversation.title)) return true;
    for (final participant in conversation.participants) {
      if (participant.userId == viewerId) continue;
      if (matches(participant.displayName) || matches(participant.handle)) return true;
    }
    final last = conversation.lastMessage;
    return last != null && !last.deletedForEveryone && matches(last.body);
  }).toList(growable: false);
}
