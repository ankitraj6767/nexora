import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../core/realtime_client.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/conversation.dart';
import '../../models/presence.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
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
  int? _requestCount;
  late final Services _services;
  late int _scopeSession, _scopeEpoch;
  late bool _scopeValidated;
  String? _scopeViewer;
  StreamSubscription<void>? _scopeChanges;
  int _loadGeneration = 0;
  StreamSubscription<RealtimeFrame>? _frames;

  /// Signed cursor is opaque and remains authoritative even on an empty page.
  static const _pageSize = 30;
  bool _hasMore = false;
  bool _loadingMore = false;
  bool _signedInbox = true;
  String? _inboxCursor;
  DateTime? _legacyBefore;
  final _consumedCursors = <String>{};

  DateTime? _oldestTime(List<Conversation> rows) => rows
      .map((c) => c.lastMessageAt ?? c.createdAt)
      .whereType<DateTime>()
      .fold<DateTime?>(
        null,
        (oldest, t) => oldest == null || t.isBefore(oldest) ? t : oldest,
      );

  final _search = TextEditingController();
  String _query = '';
  bool _unreadOnly = false;

  /// True while showing the cached copy because the inbox could not be fetched.
  bool _offlineCopy = false;

  /// Presence of direct-conversation counterparts, by user id.
  Map<String, Presence> _presence = const {};

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scopeSession = _services.api.sessionGeneration;
    _scopeEpoch = _services.api.credentialEpoch;
    _scopeValidated = _services.session.isValidated;
    _scopeViewer = _services.session.profileCacheOwner;
    _services.session.addListener(_onScopeChanged);
    _scopeChanges = _services.api.credentialEpochChanges.listen(
      (_) => _onScopeChanged(),
    );
    _load();
    // A message arriving anywhere reorders the inbox, so the list follows the socket.
    _frames = _services.realtime.frames.listen((frame) {
      if (frame.type == 'MSG') _load(quiet: true);
    });
  }

  @override
  void dispose() {
    _frames?.cancel();
    _scopeChanges?.cancel();
    _services.session.removeListener(_onScopeChanged);
    _search.dispose();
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
    final epoch = _services.api.credentialEpoch,
        validated = _services.session.isValidated;
    if (_scopeSession == session && _scopeViewer == viewer) {
      if (_scopeEpoch == epoch && _scopeValidated == validated) return;
      // Search results are live only and retire across credential/validation
      // changes; the existing same-owner ordinary offline inbox is unchanged.
      setState(() {
        _scopeEpoch = epoch;
        _scopeValidated = validated;
        if (_query.isNotEmpty) {
          _search.clear();
          _query = '';
        }
      });
      return;
    }
    _scopeSession = session;
    _scopeEpoch = epoch;
    _scopeValidated = validated;
    _scopeViewer = viewer;
    _loadGeneration++;
    setState(() {
      _conversations = const [];
      _presence = const {};
      _requestCount = null;
      _search.clear();
      _query = '';
      _unreadOnly = false;
      _offlineCopy = false;
      _hasMore = false;
      _inboxCursor = null;
      _legacyBefore = null;
      _consumedCursors.clear();
      _loadingMore = false;
      _error = null;
      _loading = true;
    });
    if (viewer != null) _load();
  }

  bool _searchCurrent(String owner, int session, int epoch) =>
      mounted &&
      _ownsScope &&
      _scopeViewer == owner &&
      _services.session.isValidated &&
      _services.session.status == AuthStatus.signedIn &&
      _services.api.hasSession &&
      _services.api.sessionGeneration == session &&
      _services.api.credentialEpoch == epoch;

  Future<void> _load({bool quiet = false}) async {
    if (!mounted || !_ownsScope || (quiet && _loading)) return;
    final generation = ++_loadGeneration;
    bool current() => mounted && _ownsScope && generation == _loadGeneration;
    setState(() {
      _loadingMore = false;
      if (!quiet) {
        _loading = true;
        _error = null;
      }
    });
    final services = _services;
    try {
      List<Conversation> conversations;
      String? cursor;
      var signed = true;
      try {
        final page = await services.messages.inboxPage(limit: _pageSize);
        conversations = page.items;
        cursor = page.nextCursor;
      } on ApiException catch (error) {
        if (!error.isNotFound || !current()) rethrow;
        signed = false;
        conversations = await services.messages.inbox(limit: _pageSize);
      }
      if (!mounted || !current()) return;
      final requests = await services.messages.requestCount();
      if (!mounted || !current()) return;
      setState(() {
        // A refresh is a new authorized cursor chain. Older rows from
        // the previous snapshot must not survive a membership/privacy change.
        _conversations = conversations;
        _presence = const {};
        _signedInbox = signed;
        _inboxCursor = cursor;
        _legacyBefore = !signed && conversations.length >= _pageSize
            ? _oldestTime(conversations)
            : null;
        _consumedCursors.clear();
        _hasMore = signed ? cursor != null : _legacyBefore != null;
        _requestCount = requests;
        _loading = false;
        _error = null;
        _offlineCopy = false;
      });
      _loadPresence(conversations, generation);
    } catch (error) {
      if (!mounted || !current()) return;
      // A quiet refresh can retain the same viewer's visible copy only
      // when disconnected. A denied or malformed response is not a live inbox.
      if (quiet && error is ApiException && error.isNetwork) {
        setState(() {
          _requestCount = null;
          _offlineCopy = true;
          _hasMore = false;
          _inboxCursor = null;
          _legacyBefore = null;
          _consumedCursors.clear();
        });
        return;
      }
      if (error is ApiException && error.isNetwork) {
        final cached = await services.messages.cachedInbox();
        if (!mounted || !current()) return;
        if (cached != null && cached.isNotEmpty) {
          setState(() {
            _conversations = cached;
            _requestCount = null;
            _presence = const {};
            _hasMore = false;
            _inboxCursor = null;
            _legacyBefore = null;
            _consumedCursors.clear();
            _offlineCopy = true;
            _loading = false;
            _error = null;
          });
          return;
        }
      }
      setState(() {
        _conversations = const [];
        _presence = const {};
        _hasMore = false;
        _inboxCursor = null;
        _legacyBefore = null;
        _consumedCursors.clear();
        _requestCount = null;
        _error = error;
        _loading = false;
      });
    }
  }

  /// Presence for the other person in each direct conversation. Incoming
  /// requests need no presence enrichment in the ordinary inbox.
  Future<void> _loadPresence(
    List<Conversation> conversations,
    int generation,
  ) async {
    final viewerId = _scopeViewer;
    if (viewerId == null) return;
    final ids = [
      for (final conversation in conversations)
        if (!conversation.isGroup && !conversation.isIncomingRequest)
          conversation.counterpart(viewerId: viewerId)?.userId,
    ].whereType<String>();
    try {
      final presence = await _services.presence.query(ids);
      if (mounted && _ownsScope && generation == _loadGeneration) {
        setState(() => _presence = presence);
      }
    } catch (_) {
      // Presence is decoration on the inbox; a failure leaves the dots off.
    }
  }

  /// The next page of the inbox, older than anything loaded. Cursor is from
  /// the unfiltered list so a full page of held requests cannot hide later rows.
  Future<void> _loadMore() async {
    if (!_ownsScope || _loadingMore || !_hasMore) return;
    final generation = _loadGeneration;
    bool current() => mounted && _ownsScope && generation == _loadGeneration;
    final cursor = _inboxCursor;
    final before = _legacyBefore;
    if (_signedInbox ? cursor == null : before == null) return;
    setState(() => _loadingMore = true);
    try {
      List<Conversation> rows;
      String? next;
      if (_signedInbox) {
        final page = await _services.messages.inboxPage(
          cursor: cursor,
          limit: _pageSize,
        );
        next = page.nextCursor;
        if (next != null &&
            (next == cursor || _consumedCursors.contains(next))) {
          throw const FormatException('Inbox cursor did not advance.');
        }
        rows = page.items;
      } else {
        rows = await _services.messages.inbox(before: before, limit: _pageSize);
      }
      if (!current()) return;
      setState(() {
        final known = _conversations.map((c) => c.id).toSet();
        _conversations = [
          ..._conversations,
          ...rows.where((c) => known.add(c.id)),
        ];
        if (_signedInbox) {
          if (cursor != null) _consumedCursors.add(cursor);
          _inboxCursor = next;
          _hasMore = next != null;
        } else {
          final oldest = _oldestTime(rows);
          _legacyBefore =
              rows.length >= _pageSize &&
                  oldest != null &&
                  oldest.isBefore(before!)
              ? oldest
              : null;
          _hasMore = _legacyBefore != null;
        }
        _loadingMore = false;
      });
      _loadPresence(_conversations, generation);
    } catch (error) {
      if (!mounted || !current()) return;
      setState(() => _loadingMore = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _openRequests() async {
    if (!_ownsScope) return;
    final session = _scopeSession;
    final viewer = _scopeViewer;
    await context.push('/messages/requests');
    if (mounted &&
        _ownsScope &&
        session == _scopeSession &&
        viewer == _scopeViewer) {
      await _load();
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final viewerId = NexoraScope.of(context).session.me?.userId;
    final loaded = filterInbox(_conversations, '', viewerId: viewerId);
    final visible = _unreadOnly
        ? loaded.where((conversation) => conversation.hasUnread).toList()
        : loaded;
    final query = _query.trim(), searching = query.isNotEmpty;
    final searchOwner = _scopeViewer,
        searchSession = _scopeSession,
        searchEpoch = _scopeEpoch;
    bool searchCurrent() =>
        searchOwner != null &&
        _searchCurrent(searchOwner, searchSession, searchEpoch);
    bool sameInputScope() =>
        mounted &&
        _ownsScope &&
        _scopeViewer == searchOwner &&
        _services.api.sessionGeneration == searchSession &&
        _services.api.credentialEpoch == searchEpoch;

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.navMessages),
        actions: [
          IconButton(
            key: const Key('message-requests-open'),
            onPressed: _ownsScope ? _openRequests : null,
            icon: const Icon(Icons.mark_email_unread_outlined),
            tooltip: l10n.messagesRequests,
          ),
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
            padding: const EdgeInsetsDirectional.fromSTEB(
              Space.x12,
              0,
              Space.x12,
              Space.x8,
            ),
            child: TextField(
              key: const Key('inbox-search'),
              controller: _search,
              onChanged: (value) {
                if (sameInputScope()) setState(() => _query = value);
              },
              maxLength: 200,
              textInputAction: TextInputAction.search,
              decoration: InputDecoration(
                isDense: true,
                counterText: '',
                prefixIcon: const Icon(Icons.search, size: 20),
                hintText: l10n.messagesSearchHint,
                suffixIcon: searching
                    ? IconButton(
                        onPressed: () {
                          if (!sameInputScope()) return;
                          setState(() {
                            _search.clear();
                            _query = '';
                          });
                        },
                        icon: const Icon(Icons.close, size: 18),
                        tooltip: l10n.messagesSearchClear,
                      )
                    : null,
              ),
            ),
          ),
        ),
      ),
      body: searching
          ? !searchCurrent()
                ? EmptyStateView(
                    title: l10n.messagesSearchUnavailableTitle,
                    message: l10n.messagesSearchUnavailableBody,
                    icon: Icons.search_off,
                  )
                : query.runes.length > 200
                ? EmptyStateView(
                    title: l10n.messagesSearchTooLong,
                    message: l10n.messagesSearchTooLongBody,
                    icon: Icons.search_off,
                  )
                : _InboxSearchPane(
                    key: ValueKey((
                      searchOwner,
                      searchSession,
                      searchEpoch,
                      query,
                    )),
                    services: _services,
                    owner: searchOwner!,
                    query: query,
                    scopeCurrent: () =>
                        searchCurrent() && _query.trim() == query,
                  )
          : !_ownsScope || _loading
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
                  _requestsRow(context, l10n),
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                    child: Wrap(
                      spacing: Space.x8,
                      children: [
                        ChoiceChip(
                          label: Text(l10n.messagesInboxAllLoaded),
                          selected: !_unreadOnly,
                          onSelected: (selected) {
                            if (selected) setState(() => _unreadOnly = false);
                          },
                        ),
                        ChoiceChip(
                          label: Text(l10n.messagesInboxUnreadLoaded),
                          selected: _unreadOnly,
                          onSelected: (selected) {
                            if (selected) setState(() => _unreadOnly = true);
                          },
                        ),
                      ],
                    ),
                  ),
                  if (_unreadOnly && visible.isEmpty)
                    Padding(
                      padding: const EdgeInsets.all(Space.x16),
                      child: Text(l10n.messagesInboxNoLoadedUnread),
                    )
                  else if (visible.isEmpty && !_hasMore)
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
                        online:
                            !conversation.isGroup &&
                            _presence[conversation
                                        .counterpart(viewerId: viewerId ?? '')
                                        ?.userId]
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
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                ),
                              )
                            : OutlinedButton(
                                key: const Key('inbox-load-more'),
                                onPressed: _loadMore,
                                style: OutlinedButton.styleFrom(
                                  minimumSize: const Size(0, 44),
                                ),
                                child: Text(l10n.messagesLoadMore),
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
      key: const Key('message-requests-row'),
      onTap: _openRequests,
      leading: Container(
        width: 40,
        height: 40,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: colors.accentSubtle,
          shape: BoxShape.circle,
        ),
        child: Icon(
          Icons.mark_email_unread_outlined,
          size: 18,
          color: colors.accent,
        ),
      ),
      title: Text(
        l10n.messagesRequests,
        style: const TextStyle(fontWeight: FontWeight.w600),
      ),
      subtitle: _requestCount != null && _requestCount! > 0
          ? Text(
              l10n.messagesRequestsWaiting(_requestCount!),
              style: TextStyle(color: colors.textMuted, fontSize: 12),
            )
          : null,
      trailing: const Icon(Icons.chevron_right),
    );
  }
}

/// A query owns a fresh opaque cursor chain. No cached inbox fallback,
/// presence lookup or message-text search is performed here.
class _InboxSearchPane extends StatefulWidget {
  const _InboxSearchPane({
    super.key,
    required this.services,
    required this.owner,
    required this.query,
    required this.scopeCurrent,
  });
  final Services services;
  final String owner, query;
  final bool Function() scopeCurrent;
  @override
  State<_InboxSearchPane> createState() => _InboxSearchPaneState();
}

class _InboxSearchPaneState extends State<_InboxSearchPane> {
  List<Conversation> _rows = const [];
  String? _next;
  final _consumed = <String>{};
  Object? _error, _moreError;
  bool _loading = true, _more = false;
  int _generation = 0;
  Timer? _debounce;
  bool _current(int generation) =>
      mounted && widget.scopeCurrent() && generation == _generation;
  bool _denied(Object e) =>
      e is ApiException && (e.isForbidden || e.isNotFound);
  @override
  void initState() {
    super.initState();
    _debounce = Timer(const Duration(milliseconds: 350), _load);
  }

  @override
  void dispose() {
    _debounce?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    if (!widget.scopeCurrent() || !mounted) return;
    final generation = ++_generation;
    setState(() {
      _loading = true;
      _rows = const [];
      _next = null;
      _error = null;
      _moreError = null;
      _more = false;
      _consumed.clear();
    });
    try {
      final page = await widget.services.messages.searchInboxExact(
        widget.owner,
        widget.query,
      );
      if (!_current(generation)) return;
      setState(() {
        _rows = page.items;
        _next = page.nextCursor;
        _loading = false;
      });
    } catch (e) {
      if (_current(generation)) {
        setState(() {
          _error = e;
          _loading = false;
        });
      }
    }
  }

  Future<void> _loadMore() async {
    final cursor = _next, generation = _generation;
    if (cursor == null || _more || !_current(generation)) return;
    setState(() {
      _more = true;
      _moreError = null;
    });
    try {
      final page = await widget.services.messages.searchInboxExact(
        widget.owner,
        widget.query,
        cursor: cursor,
      );
      if (!_current(generation)) return;
      final ids = _rows.map((row) => row.id).toSet();
      if ((page.nextCursor != null && _consumed.contains(page.nextCursor)) ||
          page.items.any((row) => ids.contains(row.id))) {
        throw const FormatException(
          'Unconfirmed conversation search continuation',
        );
      }
      setState(() {
        _consumed.add(cursor);
        _rows = List.unmodifiable([..._rows, ...page.items]);
        _next = page.nextCursor;
      });
    } catch (e) {
      if (!_current(generation)) return;
      if (_denied(e)) {
        setState(() {
          _rows = const [];
          _next = null;
          _error = e;
        });
      } else {
        setState(() => _moreError = e);
      }
    } finally {
      if (_current(generation)) setState(() => _more = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L10n.of(context), generation = _generation;
    if (_loading) return const SkeletonFeed(rows: 5);
    if (_error != null) return ErrorStateView(error: _error!, onRetry: _load);
    if (_rows.isEmpty && _next == null) {
      return EmptyStateView(
        title: l.emptySearchNoResults(widget.query),
        message: l.messagesSearchNoMatches,
        icon: Icons.search_off,
        action: OutlinedButton(onPressed: _load, child: Text(l.actionRetry)),
      );
    }
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        children: [
          for (final row in _rows)
            _ConversationRow(
              conversation: row,
              viewerId: widget.owner,
              scopeCurrent: () => _current(generation) && _rows.contains(row),
            ),
          if (_next != null)
            Padding(
              padding: const EdgeInsets.all(Space.x16),
              child: OutlinedButton(
                key: const Key('inbox-search-load-more'),
                onPressed: _more ? null : _loadMore,
                child: Text(
                  _moreError != null
                      ? l.stateLoadMoreFailed
                      : l.messagesSearchOlder,
                ),
              ),
            ),
          if (_more) const LoadingState(),
        ],
      ),
    );
  }
}

class _ConversationRow extends StatelessWidget {
  const _ConversationRow({
    required this.conversation,
    required this.viewerId,
    this.online = false,
    this.scopeCurrent,
  });

  final Conversation conversation;
  final String? viewerId;
  final bool Function()? scopeCurrent;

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
      onTap: () {
        if (scopeCurrent?.call() == false) return;
        context.push('/messages/${conversation.id}');
      },
      leading: conversation.isGroup
          ? Container(
              width: 40,
              height: 40,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: colors.surfaceSunken,
                shape: BoxShape.circle,
              ),
              child: Icon(
                Icons.groups_outlined,
                size: 20,
                color: colors.textMuted,
              ),
            )
          : Semantics(
              label: online ? l10n.presenceOnline : null,
              child: Stack(
                clipBehavior: Clip.none,
                children: [
                  Avatar(
                    label: title,
                    seed:
                        conversation
                            .counterpart(viewerId: viewerId ?? '')
                            ?.userId ??
                        conversation.id,
                  ),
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
                  : viewerId != null &&
                        preview.collapsesAsBlocked(viewerId: viewerId!)
                  ? l10n.messagesFromBlockedAccount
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
/// message's text. Local helper retained for existing local consumers.
/// The current inbox search screen uses the separate authenticated server endpoint.
List<Conversation> filterInbox(
  List<Conversation> conversations,
  String query, {
  String? viewerId,
}) {
  final inbox = conversations.where(
    (conversation) => !conversation.isIncomingRequest,
  );
  final needle = query.trim().toLowerCase();
  if (needle.isEmpty) return inbox.toList(growable: false);
  final bare = needle.startsWith('@') ? needle.substring(1) : needle;
  bool matches(String? value) =>
      value != null && value.toLowerCase().contains(bare);
  return inbox
      .where((conversation) {
        if (matches(conversation.displayTitle(viewerId: viewerId)) ||
            matches(conversation.title)) {
          return true;
        }
        for (final participant in conversation.participants) {
          if (participant.userId == viewerId) continue;
          if (matches(participant.displayName) || matches(participant.handle)) {
            return true;
          }
        }
        final last = conversation.lastMessage;
        return last != null && !last.deletedForEveryone && matches(last.body);
      })
      .toList(growable: false);
}
