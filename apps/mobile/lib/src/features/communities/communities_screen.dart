import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../models/cursor_page.dart';
import '../../services/session_controller.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/community.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/states.dart';

/// Community discovery, exact search and current owner's joined communities.
class CommunitiesScreen extends StatefulWidget {
  const CommunitiesScreen({super.key});
  @override
  State<CommunitiesScreen> createState() => _CommunitiesScreenState();
}

typedef _CommunityScope = ({String owner, int session, int epoch});

class _CommunitiesScreenState extends State<CommunitiesScreen> {
  final _search = TextEditingController();
  Timer? _debounce;
  String _query = '';
  String? _category;
  bool _searchPending = false;
  int? _invites;
  bool _inviteCountFresh = false;
  int _inviteCountGeneration = 0, _scopeGeneration = 0;
  late final Services _services;
  _CommunityScope? _scope;
  StreamSubscription<void>? _credentials;

  _CommunityScope? _readScope() {
    final owner = _services.session.profileCacheOwner;
    if (owner == null ||
        !_services.api.hasSession ||
        !_services.session.isValidated ||
        _services.session.status != AuthStatus.signedIn) {
      return null;
    }
    return (
      owner: owner,
      session: _services.api.sessionGeneration,
      epoch: _services.api.credentialEpoch,
    );
  }

  bool _current(_CommunityScope scope, int generation) =>
      mounted &&
      _scope == scope &&
      _readScope() == scope &&
      _scopeGeneration == generation;

  void _syncScope() {
    if (!mounted) return;
    final next = _readScope();
    if (next == _scope) return;
    _debounce?.cancel();
    setState(() {
      _scope = next;
      _scopeGeneration++;
      _inviteCountGeneration++;
      _search.clear();
      _query = '';
      _category = null;
      _searchPending = false;
      _invites = null;
      _inviteCountFresh = false;
    });
    if (next != null) _loadInviteCount();
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scope = _readScope();
    _services.session.addListener(_syncScope);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _syncScope(),
    );
    _loadInviteCount();
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncScope);
    _credentials?.cancel();
    _debounce?.cancel();
    _search.dispose();
    super.dispose();
  }

  Future<void> _loadInviteCount() async {
    final scope = _scope, scopeGeneration = _scopeGeneration;
    if (scope == null || !_current(scope, scopeGeneration)) return;
    final generation = ++_inviteCountGeneration;
    final count = await _services.communities.invitationCount();
    if (_current(scope, scopeGeneration) &&
        generation == _inviteCountGeneration) {
      setState(() {
        _inviteCountFresh = count != null;
        if (count != null) _invites = count;
      });
    }
  }

  void _onSearchChanged(String value) {
    final scope = _scope, generation = _scopeGeneration;
    if (scope == null || !_current(scope, generation)) return;
    final next = value.trim();
    if (next == _query) return;
    _debounce?.cancel();
    // Retire old rows as soon as the input changes, not after the debounce.
    setState(() {
      _query = next;
      _category = null;
      _searchPending = next.length >= 2;
    });
    if (next.length < 2) return;
    _debounce = Timer(const Duration(milliseconds: 350), () {
      if (_current(scope, generation) && _query == next) {
        setState(() => _searchPending = false);
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final l = L10n.of(context),
        scope = _scope,
        generation = _scopeGeneration,
        queryForBuild = _query,
        categoryForBuild = _category;
    final current = scope != null && _current(scope, generation);
    return DefaultTabController(
      key: ValueKey(generation),
      length: 2,
      child: Scaffold(
        appBar: AppBar(
          title: Text(l.communitiesTitle),
          actions: [
            IconButton(
              key: const Key('community-invites-open'),
              onPressed: !current
                  ? null
                  : () async {
                      if (!_current(scope, generation)) return;
                      await context.push('/communities/invites');
                      if (mounted && _current(scope, generation)) {
                        _loadInviteCount();
                      }
                    },
              icon: (_invites ?? 0) > 0
                  ? Badge(
                      label: Text('$_invites'),
                      child: const Icon(Icons.mail_outline),
                    )
                  : const Icon(Icons.mail_outline),
              tooltip: _inviteCountFresh
                  ? l.communitiesInvitations
                  : _invites == null
                  ? l.communitiesInviteCountUnavailable
                  : l.communitiesInviteCountLastKnown(_invites!),
            ),
            IconButton(
              onPressed: !current
                  ? null
                  : () {
                      if (_current(scope, generation)) {
                        context.push('/communities/new');
                      }
                    },
              icon: const Icon(Icons.add),
              tooltip: l.communitiesCreate,
            ),
          ],
          bottom: TabBar(
            tabs: [
              Tab(text: l.communitiesDiscover),
              Tab(text: l.communitiesMine),
            ],
          ),
        ),
        body: !current
            ? EmptyStateView(
                title: l.communitySettingsUnavailableTitle,
                message: l.communitySettingsUnavailableBody,
              )
            : Column(
                children: [
                  Align(
                    alignment: AlignmentDirectional.centerStart,
                    child: TextButton.icon(
                      onPressed: () {
                        if (_current(scope, generation)) {
                          context.push('/communities/pending');
                        }
                      },
                      icon: const Icon(Icons.pending_actions_outlined),
                      label: Text(l.communityOwnPendingTitle),
                    ),
                  ),
                  Expanded(
                    child: TabBarView(
                      children: [
                        Column(
                          children: [
                            Padding(
                              padding: const EdgeInsets.all(Space.x12),
                              child: TextField(
                                controller: _search,
                                onChanged: (value) {
                                  if (_current(scope, generation)) {
                                    _onSearchChanged(value);
                                  }
                                },
                                maxLength: 200,
                                decoration: InputDecoration(
                                  hintText: l.communityListSearchHint,
                                  prefixIcon: const Icon(Icons.search),
                                  isDense: true,
                                  counterText: '',
                                  suffixIcon: _query.isEmpty
                                      ? null
                                      : IconButton(
                                          onPressed: () {
                                            if (!_current(scope, generation)) {
                                              return;
                                            }
                                            _search.clear();
                                            _onSearchChanged('');
                                          },
                                          icon: const Icon(Icons.close),
                                          tooltip: l.messagesSearchClear,
                                        ),
                                ),
                              ),
                            ),
                            if (categoryForBuild != null)
                              ListTile(
                                dense: true,
                                title: Text(
                                  l.communityListCategoryFilter(
                                    categoryForBuild,
                                  ),
                                ),
                                trailing: TextButton(
                                  onPressed: () {
                                    if (_current(scope, generation) &&
                                        _category == categoryForBuild) {
                                      setState(() => _category = null);
                                    }
                                  },
                                  child: Text(l.searchFilterClear),
                                ),
                              ),
                            Expanded(
                              child: _searchPending
                                  ? const LoadingState()
                                  : _query.length == 1
                                  ? EmptyStateView(
                                      title: l.communityListSearchMoreTitle,
                                      message: l.communityListSearchMoreBody,
                                      icon: Icons.search,
                                    )
                                  : _CommunityBrowsePane(
                                      key: ValueKey((
                                        generation,
                                        queryForBuild,
                                        categoryForBuild,
                                      )),
                                      scopeCurrent: () =>
                                          _current(scope, generation) &&
                                          _query == queryForBuild &&
                                          _category == categoryForBuild,
                                      loader: (cursor) => queryForBuild.isEmpty
                                          ? _services.communities.browseExact(
                                              scope.owner,
                                              mine: false,
                                              category: categoryForBuild,
                                              cursor: cursor,
                                            )
                                          : _services.communities
                                                .browseSearchExact(
                                                  scope.owner,
                                                  queryForBuild,
                                                ),
                                      bounded: queryForBuild.isNotEmpty,
                                      onCategory:
                                          queryForBuild.isEmpty &&
                                              categoryForBuild == null
                                          ? (category) {
                                              if (_current(scope, generation) &&
                                                  _query.isEmpty &&
                                                  _category == null) {
                                                setState(
                                                  () => _category = category,
                                                );
                                              }
                                            }
                                          : null,
                                      emptyTitle: categoryForBuild != null
                                          ? l.communityListNoMatchesTitle
                                          : queryForBuild.isEmpty
                                          ? l.communityListEmptyTitle
                                          : l.communityListNoMatchesTitle,
                                      emptyMessage: categoryForBuild != null
                                          ? l.communityListCategoryEmpty
                                          : queryForBuild.isEmpty
                                          ? l.communityListEmptyBody
                                          : l.communityListNoMatchesBody,
                                    ),
                            ),
                          ],
                        ),
                        _CommunityBrowsePane(
                          key: ValueKey('mine-$generation'),
                          scopeCurrent: () => _current(scope, generation),
                          loader: (cursor) => _services.communities.browseExact(
                            scope.owner,
                            mine: true,
                            cursor: cursor,
                          ),
                          bounded: true,
                          emptyTitle: l.communityListMineEmptyTitle,
                          emptyMessage: l.communityListMineEmptyBody,
                          emptyAction: FilledButton(
                            onPressed: () {
                              if (_current(scope, generation)) {
                                context.push('/communities/new');
                              }
                            },
                            child: Text(l.communitiesCreate),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
      ),
    );
  }
}

/// A current scope owns one opaque cursor chain. Bounded search/member views
/// do not claim complete history when the native endpoint has no continuation.
class _CommunityBrowsePane extends StatefulWidget {
  const _CommunityBrowsePane({
    super.key,
    required this.scopeCurrent,
    required this.loader,
    required this.bounded,
    required this.emptyTitle,
    required this.emptyMessage,
    this.emptyAction,
    this.onCategory,
  });
  final bool Function() scopeCurrent;
  final Future<CursorPage<Community>> Function(String?) loader;
  final bool bounded;
  final String emptyTitle, emptyMessage;
  final Widget? emptyAction;
  final ValueChanged<String>? onCategory;
  @override
  State<_CommunityBrowsePane> createState() => _CommunityBrowsePaneState();
}

class _CommunityBrowsePaneState extends State<_CommunityBrowsePane> {
  List<Community> _rows = const [];
  String? _next;
  final _consumed = <String>{};
  bool _loading = true, _more = false;
  Object? _error, _moreError;
  int _generation = 0;
  bool _current(int generation) =>
      mounted && widget.scopeCurrent() && generation == _generation;
  bool _denied(Object e) =>
      e is ApiException && (e.isForbidden || e.isNotFound);
  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final generation = ++_generation;
    if (!widget.scopeCurrent()) return;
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
      final page = await widget.loader(null);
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
      final page = await widget.loader(cursor);
      if (!_current(generation)) return;
      final ids = _rows.map((row) => row.id).toSet();
      if ((page.nextCursor != null && _consumed.contains(page.nextCursor)) ||
          page.items.any((row) => ids.contains(row.id))) {
        throw const FormatException('Unconfirmed community continuation');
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
    if (_loading) return const LoadingState();
    if (_error != null) return ErrorStateView(error: _error!, onRetry: _load);
    if (_rows.isEmpty && _next == null) {
      return EmptyStateView(
        title: widget.emptyTitle,
        message: widget.emptyMessage,
        icon: Icons.groups_outlined,
        action:
            widget.emptyAction ??
            OutlinedButton(onPressed: _load, child: Text(l.actionRetry)),
      );
    }
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        children: [
          if (widget.bounded)
            Padding(
              padding: const EdgeInsets.all(Space.x12),
              child: Text(l.communityListBoundedWindow),
            ),
          for (final row in _rows) ...[
            CommunityTile(
              community: row,
              scopeCurrent: () => _current(generation) && _rows.contains(row),
            ),
            if (widget.onCategory != null &&
                row.category != null &&
                row.category!.trim().isNotEmpty)
              Padding(
                padding: const EdgeInsetsDirectional.only(
                  start: Space.x16,
                  end: Space.x16,
                ),
                child: Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: ActionChip(
                    label: Text(
                      l.communityListCategoryFilter(row.category!),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    onPressed: () {
                      if (_current(generation) && _rows.contains(row)) {
                        widget.onCategory?.call(row.category!);
                      }
                    },
                  ),
                ),
              ),
          ],
          if (_next != null)
            Padding(
              padding: const EdgeInsets.all(Space.x16),
              child: OutlinedButton(
                onPressed: _more ? null : _loadMore,
                child: Text(
                  _moreError != null
                      ? l.stateLoadMoreFailed
                      : l.communityListLoadMore,
                ),
              ),
            ),
          if (_more) const LoadingState(),
        ],
      ),
    );
  }
}

/// One community in a list.
class CommunityTile extends StatelessWidget {
  const CommunityTile({
    super.key,
    required this.community,
    this.trailing,
    this.scopeCurrent,
  });

  final Community community;
  final Widget? trailing;
  final bool Function()? scopeCurrent;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    return ListTile(
      onTap: () {
        if (scopeCurrent?.call() == false) return;
        context.push('/c/${community.id}');
      },
      leading: Container(
        width: 44,
        height: 44,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: colors.surfaceSunken,
          borderRadius: BorderRadius.circular(Radii.md),
        ),
        child: Icon(
          community.visibility == 'PRIVATE'
              ? Icons.lock_outline
              : community.visibility == 'RESTRICTED'
              ? Icons.shield_outlined
              : Icons.groups_outlined,
          size: 20,
          color: colors.textMuted,
        ),
      ),
      title: Row(
        children: [
          Flexible(
            child: Text(
              community.name,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
            ),
          ),
          if (community.viewerRole != null) ...[
            const SizedBox(width: Space.x6),
            Pill(label: _roleLabel(l10n, community.viewerRole!)),
          ],
        ],
      ),
      subtitle: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            [
              l10n.communityListMemberCount(
                community.memberCount,
                compactCount(community.memberCount),
              ),
              _visibilityLabel(l10n, community.visibility),
              if (community.viewerRequestPending)
                l10n.communitiesRequestPending,
            ].join(' · '),
            style: TextStyle(color: colors.textMuted, fontSize: 12),
          ),
          if (community.description != null &&
              community.description!.isNotEmpty)
            Text(
              community.description!,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: colors.textSubtle, fontSize: 12),
            ),
        ],
      ),
      trailing: trailing,
    );
  }

  static String _roleLabel(L10n l10n, String role) => switch (role) {
    'OWNER' => l10n.communityMembersRoleOwner,
    'ADMIN' => l10n.communityMembersRoleAdmin,
    'MODERATOR' => l10n.communityMembersRoleModerator,
    'MEMBER' => l10n.communityListRoleMember,
    _ => role,
  };

  static String _visibilityLabel(L10n l10n, String visibility) =>
      switch (visibility) {
        'PUBLIC' => l10n.communitySettingsVisibilityPublic,
        'RESTRICTED' => l10n.communitySettingsVisibilityRestricted,
        'PRIVATE' => l10n.communitySettingsVisibilityPrivate,
        _ => visibility,
      };
}
