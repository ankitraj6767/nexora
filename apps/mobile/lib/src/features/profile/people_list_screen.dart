import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/user_summary.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../core/api_exception.dart';
import '../../widgets/states.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/paged_list.dart';

/// Which list of people this screen shows.
enum PeopleListKind { followers, following, friends }

/// Followers, following, or friends for one account.
///
/// One screen for three lists because they differ only in the endpoint and the title. The **server**
/// decides whether the viewer may see the list at all — a refusal surfaces as an ordinary error state
/// rather than being pre-empted here, because the client cannot evaluate somebody else's privacy setting.
///
/// Native legacy keyset: preserve every raw timestamp digit and last row ID,
/// even when current profile hydration omits every returned identity. A bare
/// empty response has no next key, not proof of a complete graph.
class PeopleListScreen extends StatefulWidget {
  const PeopleListScreen({super.key, required this.handle, required this.kind});

  /// A handle or a user id, as the route carried it.
  final String handle;
  final PeopleListKind kind;

  @override
  State<PeopleListScreen> createState() => _PeopleListScreenState();
}

typedef _PeopleScope = ({
  String owner,
  int session,
  int epoch,
  String target,
  PeopleListKind kind,
});

class _PeopleListScreenState extends State<PeopleListScreen> {
  static const _pageSize = 30;
  static final _uuid = RegExp(
    r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
  );
  static final _handle = RegExp(r'^[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]$');
  late final Services _services;
  StreamSubscription<void>? _epochChanges;
  _PeopleScope? _scope;
  int _generation = 0, _listRead = 0;
  String? _userId;
  Object? _denied;
  final _seen = <String>{};
  final _loadedSearch = TextEditingController();
  GlobalKey<PagedListViewState<UserSummary>> _listKey = GlobalKey();

  _PeopleScope? _readScope() {
    final owner = _services.session.profileCacheOwner;
    final target = widget.handle.replaceFirst(RegExp(r'^@'), '').toLowerCase();
    if (owner == null ||
        !_services.api.hasSession ||
        !_services.session.isValidated ||
        _services.session.status != AuthStatus.signedIn ||
        (!_uuid.hasMatch(target) && !_handle.hasMatch(target))) {
      return null;
    }
    return (
      owner: owner,
      session: _services.api.sessionGeneration,
      epoch: _services.api.credentialEpoch,
      target: target,
      kind: widget.kind,
    );
  }

  bool _current(_PeopleScope scope, int generation) =>
      mounted &&
      _scope == scope &&
      _readScope() == scope &&
      generation == _generation &&
      _denied == null;

  void _resetList() {
    _userId = null;
    _listRead++;
    _seen.clear();
    _listKey = GlobalKey();
  }

  void _scopeChanged() {
    if (!mounted) return;
    final scope = _readScope();
    if (scope == _scope) return;
    setState(() {
      _scope = scope;
      _generation++;
      _loadedSearch.clear();
      _denied = null;
      _resetList();
    });
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scope = _readScope();
    _services.session.addListener(_scopeChanged);
    _epochChanges = _services.api.credentialEpochChanges.listen(
      (_) => _scopeChanged(),
    );
  }

  @override
  void didUpdateWidget(covariant PeopleListScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    _scopeChanged();
  }

  @override
  void dispose() {
    _services.session.removeListener(_scopeChanged);
    unawaited(_epochChanges?.cancel());
    _loadedSearch.dispose();
    super.dispose();
  }

  Future<PageResult<UserSummary>> _load(
    _PeopleScope scope,
    int generation,
    Object? cursor,
  ) async {
    if (!_current(scope, generation) ||
        (cursor != null && cursor is! ExactGraphKey)) {
      throw const FormatException('Graph scope retired');
    }
    final read = cursor == null ? ++_listRead : _listRead;
    bool current() => _current(scope, generation) && read == _listRead;
    try {
      final known = _userId;
      final userId =
          known ??
          (_uuid.hasMatch(scope.target)
              ? scope.target
              : await _services.profiles.graphTargetIdExact(
                  scope.owner,
                  scope.target,
                ));
      if (!current()) throw const FormatException('Graph scope retired');
      _userId = userId;
      final rows = await _services.social.graphRowsExact(
        userId,
        kind: scope.kind.name,
        after: cursor as ExactGraphKey?,
        limit: _pageSize,
      );
      if (!current()) throw const FormatException('Graph scope retired');
      final ids = rows.map((row) => row.beforeId).toSet();
      if (cursor != null && ids.any(_seen.contains)) {
        throw const FormatException('Duplicate graph continuation');
      }
      final summaries = await _services.profiles.graphSummariesExact(
        scope.owner,
        ids,
      );
      if (!current()) throw const FormatException('Graph scope retired');
      if (cursor == null) _seen.clear();
      _seen.addAll(ids);
      final people = [
        for (final row in rows)
          if (summaries[row.beforeId] != null) summaries[row.beforeId]!,
      ];
      return PageResult(people, nextCursor: rows.isEmpty ? null : rows.last);
    } catch (error) {
      if (current() &&
          error is ApiException &&
          (error.isForbidden || error.isNotFound)) {
        setState(() {
          _denied = error;
          _resetList();
        });
      }
      rethrow;
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context), scope = _scope, generation = _generation;
    final query = _loadedSearch.text.trim().toLowerCase();
    final title = switch (widget.kind) {
      PeopleListKind.followers => l10n.profileFollowers,
      PeopleListKind.following => l10n.profileFollowing,
      PeopleListKind.friends => l10n.profileFriends,
    };
    return Scaffold(
      appBar: AppBar(title: Text(title)),
      body: _denied != null
          ? ErrorStateView(
              error: _denied!,
              onRetry: () {
                if (_scope == scope && generation == _generation) {
                  setState(() {
                    _denied = null;
                    _resetList();
                  });
                }
              },
            )
          : scope == null || !_current(scope, generation)
          ? ErrorStateView(error: const FormatException())
          : PagedListView<UserSummary>(
              key: _listKey,
              loader: (cursor) => _load(scope, generation, cursor),
              pageSize: _pageSize,
              header: Padding(
                padding: const EdgeInsets.all(Space.x12),
                child: TextField(
                  key: const Key('people-list-loaded-search'),
                  controller: _loadedSearch,
                  onChanged: (_) => setState(() {}),
                  decoration: InputDecoration(
                    labelText: l10n.peopleListSearchLoaded,
                    prefixIcon: const Icon(Icons.search),
                    suffixIcon: _loadedSearch.text.isEmpty
                        ? null
                        : IconButton(
                            tooltip: l10n.messagesSearchClear,
                            onPressed: () {
                              _loadedSearch.clear();
                              setState(() {});
                            },
                            icon: const Icon(Icons.close),
                          ),
                  ),
                ),
              ),
              loadedFilter: query.isEmpty
                  ? null
                  : (person) =>
                        (person.displayName?.toLowerCase().contains(query) ??
                            false) ||
                        (person.handle != null &&
                            '@${person.handle}'.toLowerCase().contains(query)),
              loadedFilterEmptyMessage: l10n.peopleListNoLoadedMatches,
              emptyTitle: l10n.peopleListEmptyTitle,
              emptyMessage: switch (scope.kind) {
                PeopleListKind.followers => l10n.peopleListNoFollowers,
                PeopleListKind.following => l10n.peopleListNoFollowing,
                PeopleListKind.friends => l10n.peopleListNoFriends,
              },
              emptyIcon: Icons.people_outline,
              emptyContinuationLabel: l10n.ownListLoadMore,
              endLabel: l10n.peopleListCurrentEnd,
              itemBuilder: (context, person, index) => PersonTile(
                person: person,
                scopeCurrent: () => _current(scope, generation),
                preferUserId: true,
              ),
            ),
    );
  }
}

/// One account in a list, tappable through to their profile.
class PersonTile extends StatelessWidget {
  const PersonTile({
    super.key,
    required this.person,
    this.trailing,
    this.subtitle,
    this.scopeCurrent,
    this.preferUserId = false,
  });

  final UserSummary person;
  final Widget? trailing;
  final String? subtitle;
  final bool Function()? scopeCurrent;
  final bool preferUserId;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return ListTile(
      onTap: () {
        if (scopeCurrent?.call() == false) return;
        context.push(
          '/u/${preferUserId ? person.userId : person.handle ?? person.userId}',
        );
      },
      leading: Avatar(label: person.title, seed: person.userId),
      title: Row(
        children: [
          Flexible(
            child: Text(
              person.title,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
            ),
          ),
          if (person.verified) ...[
            const SizedBox(width: Space.x4),
            Icon(Icons.verified, size: 13, color: colors.accent),
          ],
        ],
      ),
      subtitle: Text(
        subtitle ?? (person.handle != null ? '@${person.handle}' : ''),
        style: TextStyle(color: colors.textMuted, fontSize: 12),
        overflow: TextOverflow.ellipsis,
      ),
      trailing: trailing,
    );
  }
}
