import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/own_lists.dart';
import '../../models/safety.dart';
import '../../models/search.dart';
import '../../models/user_summary.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/l10n_format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// The caller's own muted accounts, restricted accounts, or close friends — one screen for the three, because
/// they differ only in endpoint, copy and undo action, and are identical in the parts that are easy to get wrong.
///
/// ## Own lists only
/// `GET /graph/mutes`, `/graph/restrictions` and `/graph/close-friends` take no account id: they always answer
/// for the signed-in account, so nothing here could ask for anybody else's.
///
/// ## Confirmed, then optimistic, then rolled back
/// Every undo re-exposes the caller to somebody they chose to hear less from (or, for close friends, stops
/// sharing with somebody they chose), so each is confirmed first. Once confirmed the row leaves the list at
/// once; if the server refuses, it goes back in its original place and the server's reason is shown.
///
/// ## Rows whose name is withheld
/// The server keeps a row whose account the caller may no longer see — it blocked them, went private, or is
/// gone — with no handle, so the mute or restriction can still be lifted. It renders as "Account unavailable",
/// is not tappable through to a profile that would answer 404, and its undo is keyed by the row's id.
class OwnListScreen extends StatefulWidget {
  const OwnListScreen({super.key, required this.kind});

  final OwnListKind kind;

  @override
  State<OwnListScreen> createState() => _OwnListScreenState();
}

typedef _OwnListScope = ({Services services, String actor, int epoch});

class _OwnListScreenState extends State<OwnListScreen> {
  List<OwnListEntry> _entries = const [];
  GraphCursor? _next;
  Object? _error;
  Object? _pageError;
  bool _loading = true;
  bool _loadingMore = false;
  final _busy = <String>{};
  int _readGeneration = 0;
  _OwnListScope? _rowsScope;
  _OwnListScope? _closeSearchScope;

  bool get _isCloseFriends => widget.kind == OwnListKind.closeFriends;
  bool get _exactRead => widget.kind != OwnListKind.restricted;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    if (_exactRead) return _loadExact();
    setState(() {
      _loading = _entries.isEmpty;
      _error = null;
      _pageError = null;
    });
    try {
      final page = await NexoraScope.of(context).social.ownList(widget.kind);
      if (!mounted) return;
      setState(() {
        _entries = page.entries;
        _next = page.next;
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = _entries.isEmpty ? error : null;
        _loading = false;
      });
      if (_entries.isNotEmpty) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _loadMore() async {
    if (_exactRead) return _loadExact(more: true);
    final cursor = _next;
    if (cursor == null || _loadingMore) return;
    setState(() {
      _loadingMore = true;
      _pageError = null;
    });
    try {
      final page = await NexoraScope.of(context).social.ownList(widget.kind, after: cursor);
      if (!mounted) return;
      final seen = {for (final entry in _entries) entry.userId};
      setState(() {
        _entries = [..._entries, ...page.entries.where((entry) => !seen.contains(entry.userId))];
        _next = page.next;
        _loadingMore = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _pageError = error;
        _loadingMore = false;
      });
    }
  }

  _OwnListScope? _currentScope() {
    final services = NexoraScope.of(context);
    final actor = services.session.me?.userId;
    if (actor == null ||
        services.session.status != AuthStatus.signedIn ||
        !services.session.isValidated ||
        !services.api.hasSession) {
      return null;
    }
    return (services: services, actor: actor, epoch: services.api.credentialEpoch);
  }

  Future<void> _loadExact({bool more = false}) async {
    final scope = _currentScope();
    final cursor = more ? _next : null;
    // A read in the same muted-list session must not republish rows that a
    // deliberate unmute is already removing. A replacement session can load.
    if (!_isCloseFriends && scope == _rowsScope && _busy.isNotEmpty) return;
    if (more &&
        (scope == null ||
            scope != _rowsScope ||
            cursor == null ||
            _loadingMore)) {
      return;
    }
    final generation = ++_readGeneration;
    setState(() {
      if (!more) {
        _entries = const [];
        final previousScope = _isCloseFriends ? _closeSearchScope : _rowsScope;
        _rowsScope = null;
        if (scope != previousScope) _busy.clear();
        _next = null;
        _error = null;
      }
      _loading = !more && scope != null;
      _loadingMore = more;
      _pageError = null;
    });
    if (scope == null) return;
    final page = _isCloseFriends
        ? await scope.services.social.readOwnCloseFriends(after: cursor)
        : await scope.services.social.readOwnMutedAccounts(after: cursor);
    if (!mounted || generation != _readGeneration) return;
    final current = _currentScope();
    setState(() {
      _loading = false;
      _loadingMore = false;
      if (scope != current) return;
      final seen = {for (final entry in _entries) entry.userId};
      if (page == null ||
          (!_isCloseFriends &&
              more &&
              page.entries.any((entry) => seen.contains(entry.userId)))) {
        if (more) {
          // Keep the last verified boundary so Retry addresses exactly the same page.
          _pageError = const FormatException('Unconfirmed own-list page');
        }
        return;
      }
      _entries = more
          ? [..._entries, ...page.entries.where((entry) => !seen.contains(entry.userId))]
          : page.entries;
      _next = page.next;
      _rowsScope = scope;
      if (_isCloseFriends) _closeSearchScope = scope;
    });
  }

  String _title(L10n l10n, OwnListEntry entry) {
    if (entry.unavailable) return l10n.ownListUnavailable;
    final name = entry.displayName;
    return name != null && name.isNotEmpty ? name : '@${entry.handle}';
  }

  String _undoLabel(L10n l10n) => switch (widget.kind) {
        OwnListKind.muted => l10n.actionUnmute,
        OwnListKind.restricted => l10n.profileUnrestrict,
        OwnListKind.closeFriends => l10n.actionRemove,
      };

  Future<void> _undo(OwnListEntry entry) async {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    final scope = _exactRead ? _currentScope() : null;
    if (_exactRead && (scope == null || scope != _rowsScope)) return;
    final name = _title(l10n, entry);
    final (title, body, done) = switch (widget.kind) {
      OwnListKind.muted => (
          l10n.mutedAccountsUnmuteTitle(name),
          l10n.mutedAccountsUnmuteBody,
          l10n.mutedAccountsUnmuted(name),
        ),
      OwnListKind.restricted => (
          l10n.restrictedAccountsUnrestrictTitle(name),
          l10n.restrictedAccountsUnrestrictBody,
          l10n.restrictedAccountsUnrestricted(name),
        ),
      OwnListKind.closeFriends => (
          l10n.closeFriendsRemoveTitle(name),
          l10n.closeFriendsRemoveBody,
          l10n.closeFriendsRemoved(name),
        ),
    };
    final ok = await confirmDestructive(
      context,
      title: title,
      message: body,
      confirmLabel: _undoLabel(l10n),
      cancelLabel: l10n.actionCancel,
    );
    if (!ok || !mounted) return;

    // Optimistic: out of the list now, back in its place if the server refuses.
    final index = _entries.indexWhere((candidate) => candidate.userId == entry.userId);
    if (_exactRead &&
        (scope != _currentScope() || scope != _rowsScope || index < 0)) {
      return;
    }
    setState(() {
      _busy.add(entry.userId);
      _entries = _entries.where((candidate) => candidate.userId != entry.userId).toList();
    });
    try {
      await switch (widget.kind) {
        OwnListKind.muted => services.social.unmute(entry.userId),
        OwnListKind.restricted => services.social.unrestrict(entry.userId),
        OwnListKind.closeFriends => services.social.removeCloseFriend(entry.userId),
      };
      if (mounted && (!_exactRead || scope == _currentScope())) {
        showMessage(context, done);
      }
    } catch (error) {
      if (!mounted ||
          (_exactRead && (scope != _currentScope() || scope != _rowsScope))) {
        return;
      }
      setState(() {
        if (!_entries.any((candidate) => candidate.userId == entry.userId)) {
          final restored = [..._entries];
          restored.insert(index.clamp(0, restored.length), entry);
          _entries = restored;
        }
      });
      showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted && (!_exactRead || scope == _currentScope())) {
        setState(() => _busy.remove(entry.userId));
      }
    }
  }

  @override
  Widget build(BuildContext context) => _exactRead
      ? ListenableBuilder(
          listenable: NexoraScope.of(context).session,
          builder: (context, _) => _content(context),
        )
      : _content(context);

  Widget _content(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final scope = _exactRead ? _currentScope() : null;
    final verified = scope != null && scope == _rowsScope;
    final (screenTitle, lead, emptyTitle, emptyBody, emptyIcon) = switch (widget.kind) {
      OwnListKind.muted => (
          l10n.settingsMutedAccounts,
          l10n.mutedAccountsLead,
          l10n.mutedAccountsEmptyTitle,
          l10n.mutedAccountsEmptyBody,
          Icons.volume_off_outlined,
        ),
      OwnListKind.restricted => (
          l10n.settingsRestrictedAccounts,
          l10n.restrictedAccountsLead,
          l10n.restrictedAccountsEmptyTitle,
          l10n.restrictedAccountsEmptyBody,
          Icons.speaker_notes_off_outlined,
        ),
      OwnListKind.closeFriends => (
          l10n.settingsCloseFriends,
          l10n.closeFriendsLead,
          l10n.closeFriendsEmptyTitle,
          l10n.closeFriendsEmptyBody,
          Icons.star_border,
        ),
    };

    final list = RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        children: [
          Padding(
            padding: const EdgeInsets.all(Space.x16),
            child: Text(lead, style: TextStyle(color: colors.textMuted, fontSize: 13, height: 1.45)),
          ),
          if (_isCloseFriends && scope != null && scope == _closeSearchScope)
            _AddCloseFriends(key: ValueKey(scope), onAdded: _load),
          if (_exactRead && _loading)
            const Padding(
              padding: EdgeInsets.all(Space.x16),
              child: LinearProgressIndicator(),
            )
          else if (_exactRead && !verified)
            Padding(
              padding: const EdgeInsets.all(Space.x16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    _isCloseFriends
                        ? l10n.closeFriendsReadUnavailable
                        : l10n.stateErrorGeneric,
                  ),
                  TextButton(
                    key: Key(
                      _isCloseFriends
                          ? 'close-friends-retry'
                          : 'muted-accounts-retry',
                    ),
                    onPressed: scope == null ? null : _load,
                    child: Text(l10n.actionRetry),
                  ),
                ],
              ),
            )
          else ...[
            if (_entries.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: Space.x24),
                child: EmptyStateView(title: emptyTitle, message: emptyBody, icon: emptyIcon),
              )
            else
              for (final entry in _entries) _row(context, l10n, entry),
            if (_loadingMore || _pageError != null)
              PaginationFooter(
                isLoading: _loadingMore,
                error: _pageError,
                onRetry: _loadMore,
                hasMore: true,
              )
            else if (_next != null)
              Center(
                child: TextButton(
                  onPressed: _loadMore,
                  style: TextButton.styleFrom(minimumSize: const Size(kTapTarget, kTapTarget)),
                  child: Text(l10n.ownListLoadMore),
                ),
              ),
          ],
          const SizedBox(height: Space.x24),
        ],
      ),
    );

    return Scaffold(
      appBar: AppBar(title: Text(screenTitle)),
      body: _exactRead
          ? list
          : _loading
              ? const LoadingState()
              : _error != null
                  ? ErrorStateView(error: _error!, onRetry: _load)
                  : list,
    );
  }

  Widget _row(BuildContext context, L10n l10n, OwnListEntry entry) {
    final colors = context.colors;
    final title = _title(l10n, entry);
    final details = <String>[
      if (!entry.unavailable) '@${entry.handle}',
      if (widget.kind == OwnListKind.muted && entry.scope != null)
        '${_scopeLabel(l10n, entry.scope!)} · ${entry.expiresAt == null ? l10n.mutedWordsUntilUnmuted : l10n.mutedWordsUntil(dateTimeOf(context, entry.expiresAt!))}',
      if (entry.since != null) l10n.ownListSince(dateTimeOf(context, entry.since!)),
    ];
    final undo = _undoLabel(l10n);

    return ListTile(
      key: Key('own-list-${entry.userId}'),
      // Not tappable when the name is withheld: that profile would answer 404.
      onTap: entry.unavailable ? null : () => context.push('/u/${entry.handle}'),
      leading: Avatar(label: title, seed: entry.userId),
      title: Text(
        title,
        style: TextStyle(
          fontSize: 14,
          fontWeight: FontWeight.w600,
          color: entry.unavailable ? colors.textMuted : null,
        ),
      ),
      subtitle: details.isEmpty
          ? null
          : Text(details.join('\n'), style: TextStyle(color: colors.textMuted, fontSize: 12)),
      isThreeLine: details.length > 1,
      trailing: _busy.contains(entry.userId)
          ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
          : Semantics(
              button: true,
              label: l10n.ownListActionLabel(undo, title),
              excludeSemantics: true,
              child: OutlinedButton(
                onPressed: () => _undo(entry),
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size(0, kTapTarget),
                  padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                  textStyle: const TextStyle(fontSize: 13),
                ),
                child: Text(undo),
              ),
            ),
    );
  }

  static String _scopeLabel(L10n l10n, MuteScope scope) => switch (scope) {
        MuteScope.all => l10n.mutedWordsScopeAll,
        MuteScope.feed => l10n.mutedWordsScopeFeed,
        MuteScope.notifications => l10n.mutedWordsScopeNotifications,
      };
}

/// Adding close friends through people search.
///
/// Only a friend can be a close friend, and there is no "friends matching this name" endpoint, so this finds
/// people through `GET /search/users` (already gated per candidate by searchability and blocks) and lets the
/// add itself decide: a non-friend is refused with `NOT_A_FRIEND` on `targetId`, which the row says plainly.
class _AddCloseFriends extends StatefulWidget {
  const _AddCloseFriends({super.key, required this.onAdded});

  final Future<void> Function() onAdded;

  @override
  State<_AddCloseFriends> createState() => _AddCloseFriendsState();
}

class _AddCloseFriendsState extends State<_AddCloseFriends> {
  final _query = TextEditingController();
  List<SearchResult>? _results;
  String _searched = '';
  bool _searching = false;
  Object? _searchError;
  final _added = <String>{};
  final _adding = <String>{};
  final _failures = <String, String>{};

  @override
  void dispose() {
    _query.dispose();
    super.dispose();
  }

  Future<void> _search() async {
    final query = _query.text.trim();
    if (query.isEmpty || _searching) return;
    setState(() {
      _searching = true;
      _searchError = null;
    });
    try {
      final results = await NexoraScope.of(context).discovery.searchUsers(query, limit: 15);
      if (!mounted) return;
      setState(() {
        _results = results
            .where((hit) => hit.kind == 'USER' && (hit.handle?.isNotEmpty ?? false))
            .toList(growable: false);
        _searched = query;
        _searching = false;
        _failures.clear();
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _searchError = error;
        _searching = false;
      });
    }
  }

  Future<void> _add(SearchResult person) async {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    final name = person.title.isNotEmpty ? person.title : '@${person.handle}';
    // Optimistic: "Added" now, back to "Add" with the reason if the server refuses.
    setState(() {
      _added.add(person.id);
      _adding.add(person.id);
      _failures.remove(person.id);
    });
    try {
      await services.social.addCloseFriend(person.id);
      if (!mounted) return;
      showMessage(context, l10n.closeFriendsAddedMessage(name));
      await widget.onAdded();
    } catch (error) {
      if (!mounted) return;
      final message = error is ApiException && error.fieldCode('targetId') == 'NOT_A_FRIEND'
          ? l10n.closeFriendsNotFriend(name)
          : describeError(error);
      setState(() {
        _added.remove(person.id);
        _failures[person.id] = message;
      });
    } finally {
      if (mounted) setState(() => _adding.remove(person.id));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final results = _results;

    return Padding(
      padding: const EdgeInsets.fromLTRB(Space.x16, 0, Space.x16, Space.x8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(l10n.closeFriendsAddTitle, style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600)),
          const SizedBox(height: Space.x4),
          Text(l10n.closeFriendsAddHint, style: TextStyle(color: colors.textMuted, fontSize: 12)),
          const SizedBox(height: Space.x8),
          Row(
            children: [
              Expanded(
                child: TextField(
                  key: const Key('close-friends-search'),
                  controller: _query,
                  textInputAction: TextInputAction.search,
                  onSubmitted: (_) => _search(),
                  decoration: InputDecoration(
                    labelText: l10n.closeFriendsSearchLabel,
                    prefixIcon: const Icon(Icons.search),
                  ),
                ),
              ),
              const SizedBox(width: Space.x8),
              FilledButton(
                onPressed: _searching ? null : _search,
                style: FilledButton.styleFrom(minimumSize: const Size(kTapTarget, kTapTarget)),
                child: Text(l10n.closeFriendsSearchAction),
              ),
            ],
          ),
          if (_searching)
            const Padding(padding: EdgeInsets.all(Space.x16), child: Center(child: CircularProgressIndicator()))
          else if (_searchError != null)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: Space.x8),
              child: Row(
                children: [
                  Expanded(
                    child: Text(l10n.closeFriendsSearchFailed,
                        style: TextStyle(color: colors.danger, fontSize: 13)),
                  ),
                  TextButton(onPressed: _search, child: Text(l10n.actionRetry)),
                ],
              ),
            )
          else if (results != null && results.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: Space.x12),
              child: Text(l10n.closeFriendsNoResults(_searched),
                  style: TextStyle(color: colors.textMuted, fontSize: 13)),
            )
          else if (results != null)
            for (final person in results) _resultRow(context, l10n, person),
          const Divider(height: Space.x24),
        ],
      ),
    );
  }

  Widget _resultRow(BuildContext context, L10n l10n, SearchResult person) {
    final colors = context.colors;
    final name = person.title.isNotEmpty ? person.title : '@${person.handle}';
    final failure = _failures[person.id];
    return ListTile(
      key: Key('close-friend-candidate-${person.id}'),
      contentPadding: EdgeInsets.zero,
      leading: Avatar(label: name, seed: person.id),
      title: Text(name, style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600)),
      subtitle: Text(
        failure ?? '@${person.handle}',
        style: TextStyle(color: failure != null ? colors.danger : colors.textMuted, fontSize: 12),
      ),
      trailing: _added.contains(person.id)
          ? (_adding.contains(person.id)
              ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
              : Text(l10n.closeFriendsAdded, style: TextStyle(color: colors.textMuted, fontSize: 13)))
          : Semantics(
              button: true,
              label: l10n.ownListActionLabel(l10n.closeFriendsAdd, name),
              excludeSemantics: true,
              child: OutlinedButton(
                onPressed: () => _add(person),
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size(0, kTapTarget),
                  padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                  textStyle: const TextStyle(fontSize: 13),
                ),
                child: Text(l10n.closeFriendsAdd),
              ),
            ),
    );
  }
}
