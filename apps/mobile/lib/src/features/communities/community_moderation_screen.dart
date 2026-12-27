import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/community.dart';
import '../../models/post.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/l10n_format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';
import '../home/post_card.dart';

/// Four current-authority queues. An unavailable projection is never an empty
/// queue, and a scoped native receipt is required before saying a decision was made.
class CommunityModerationScreen extends StatefulWidget {
  const CommunityModerationScreen({super.key, required this.communityId});
  final String communityId;
  @override
  State<CommunityModerationScreen> createState() =>
      _CommunityModerationScreenState();
}

class _CommunityModerationScreenState extends State<CommunityModerationScreen> {
  List<Post> _pending = const [];
  List<CommunityJoinRequest> _requests = const [];
  List<Map<String, dynamic>> _bans = const [], _log = const [];
  final _requestPositions = <String, String?>{};
  final _seenCursors = <String>{};
  String? _next;
  Object? _error,
      _pendingError,
      _requestError,
      _banError,
      _logError,
      _moreError;
  bool _loading = true,
      _busy = false,
      _more = false,
      _review = false,
      _retired = false;
  late final Services _services;
  late final String _target;
  late final int _epoch, _session;
  String? _owner;
  int _generation = 0;
  StreamSubscription<void>? _credentials;
  ValueNotifier<bool> _retirement = ValueNotifier(false);
  final _signals = <ValueNotifier<bool>>[];

  String? get _actor =>
      _services.api.hasSession &&
          _services.session.isValidated &&
          _services.session.status == AuthStatus.signedIn
      ? _services.session.profileCacheOwner
      : null;
  bool get _current =>
      mounted &&
      !_retired &&
      _owner != null &&
      _owner == _actor &&
      _epoch == _services.api.credentialEpoch &&
      _session == _services.api.sessionGeneration &&
      _target == widget.communityId;
  bool _valid(int generation) => _current && generation == _generation;
  bool _authorised(Community row) =>
      row.id == _target &&
      row.canRead &&
      !row.viewerBanned &&
      (row.viewerRole == 'MODERATOR' || (row.isOwner && row.ownerId == _owner));
  bool _denied(Object e) =>
      e is ApiException && (e.isForbidden || e.isNotFound);

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _target = widget.communityId;
    _owner = _actor;
    _epoch = _services.api.credentialEpoch;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_checkScope);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _checkScope(),
    );
    _load();
  }

  @override
  void didUpdateWidget(CommunityModerationScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    _checkScope();
  }

  @override
  void dispose() {
    _services.session.removeListener(_checkScope);
    _credentials?.cancel();
    _retirement.dispose();
    for (final signal in _signals) {
      signal.dispose();
    }
    super.dispose();
  }

  void _checkScope() {
    if (!_current) _retire();
  }

  void _retireProjection() {
    _generation++;
    final old = _retirement;
    _signals.add(old);
    _retirement = ValueNotifier(false);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) old.value = true;
    });
    _pending = const [];
    _requests = const [];
    _bans = const [];
    _log = const [];
    _requestPositions.clear();
    _seenCursors.clear();
    _next = null;
    _more = false;
    _pendingError = null;
    _requestError = null;
    _banError = null;
    _logError = null;
    _moreError = null;
  }

  void _retire() {
    if (!mounted || _retired) return;
    setState(() {
      _retired = true;
      _retireProjection();
      _loading = false;
      _review = false;
      _busy = false;
      _error = null;
    });
  }

  void _requireReview() {
    setState(() {
      _retireProjection();
      _loading = false;
      _review = true;
      _error = null;
    });
  }

  Future<void> _load() async {
    if (!_current) {
      _retire();
      return;
    }
    setState(() {
      _retireProjection();
      _loading = true;
      _review = false;
      _error = null;
    });
    final generation = _generation;
    try {
      final community = await _services.communities.byIdExact(_target);
      if (!_valid(generation)) return;
      if (!_authorised(community)) {
        _retire();
        return;
      }
      try {
        final rows = await _services.posts.communityPendingExact(_target);
        if (!_valid(generation)) return;
        _pending = rows;
      } catch (e) {
        if (!_valid(generation)) return;
        if (_denied(e)) {
          _retire();
          return;
        }
        _pendingError = e;
      }
      try {
        final page = await _services.communities.joinRequestsExact(_target);
        if (!_valid(generation)) return;
        _requests = page.items;
        _next = page.nextCursor;
        for (final row in page.items) {
          _requestPositions[row.requestId] = null;
        }
      } catch (e) {
        if (!_valid(generation)) return;
        if (_denied(e)) {
          _retire();
          return;
        }
        _requestError = e;
      }
      try {
        final rows = await _services.communities.bansExact(_target);
        if (!_valid(generation)) return;
        _bans = rows;
      } catch (e) {
        if (!_valid(generation)) return;
        if (_denied(e)) {
          _retire();
          return;
        }
        _banError = e;
      }
      try {
        final rows = await _services.communities.moderationLogExact(_target);
        if (!_valid(generation)) return;
        _log = rows;
      } catch (e) {
        if (!_valid(generation)) return;
        if (_denied(e)) {
          _retire();
          return;
        }
        _logError = e;
      }
      if (_valid(generation)) setState(() => _loading = false);
    } catch (e) {
      if (!_valid(generation)) return;
      if (_denied(e)) {
        _retire();
        return;
      }
      setState(() {
        _error = e;
        _loading = false;
      });
    }
  }

  Future<void> _loadMore() async {
    final cursor = _next, generation = _generation;
    if (!_valid(generation) || cursor == null || _busy || _more) return;
    setState(() {
      _more = true;
      _moreError = null;
    });
    try {
      final page = await _services.communities.joinRequestsExact(
        _target,
        cursor: cursor,
      );
      if (!_valid(generation)) return;
      if ((page.nextCursor != null && _seenCursors.contains(page.nextCursor)) ||
          page.items.any(
            (row) => _requestPositions.containsKey(row.requestId),
          )) {
        throw const FormatException('Unconfirmed join request continuation');
      }
      setState(() {
        _seenCursors.add(cursor);
        for (final row in page.items) {
          _requestPositions[row.requestId] = cursor;
        }
        _requests = List.unmodifiable([..._requests, ...page.items]);
        _next = page.nextCursor;
      });
    } catch (e) {
      if (!_valid(generation)) return;
      if (_denied(e)) {
        _retire();
        return;
      }
      setState(() => _moreError = e);
    } finally {
      if (_valid(generation)) setState(() => _more = false);
    }
  }

  Future<void> _act({
    required int generation,
    required Future<bool> Function() preflight,
    required Future<void> Function() action,
    required String success,
  }) async {
    if (!_valid(generation) || _busy || _more || _review || _loading) return;
    setState(() => _busy = true);
    var dispatched = false;
    try {
      final fresh = await _services.communities.byIdExact(_target);
      if (!_valid(generation)) return;
      if (!_authorised(fresh)) {
        _retire();
        return;
      }
      final selected = await preflight();
      if (!_valid(generation)) return;
      if (!selected) {
        _requireReview();
        return;
      }
      dispatched = true;
      await action();
      if (!_valid(generation)) return;
      if (mounted) showMessage(context, success);
      await _load();
    } catch (e) {
      if (!mounted || !_valid(generation)) return;
      if (_denied(e)) {
        _retire();
        return;
      }
      if (dispatched) {
        _requireReview();
      } else {
        showMessage(context, describeError(e), isError: true);
      }
    } finally {
      if (_current) setState(() => _busy = false);
    }
  }

  Future<void> _postDecision(Post row, int generation, bool approve) async {
    if (!_valid(generation) || !_pending.contains(row)) return;
    final l = L10n.of(context);
    await _act(
      generation: generation,
      preflight: () async {
        final rows = await _services.posts.communityPendingExact(_target);
        return rows.any(
          (post) =>
              post.id == row.id &&
              post.authorId == row.authorId &&
              post.body == row.body &&
              post.editedAt == row.editedAt &&
              post.media.map((asset) => asset.id).join(',') ==
                  row.media.map((asset) => asset.id).join(','),
        );
      },
      action: () => _services.posts.decideCommunityPostExact(
        _target,
        row.id,
        approve: approve,
      ),
      success: approve
          ? l.communityModerationApproved
          : l.communityModerationRejected,
    );
  }

  Future<void> _joinDecision(
    CommunityJoinRequest row,
    int generation,
    bool approve,
  ) async {
    if (!_valid(generation) || !_requests.contains(row)) return;
    final cursor = _requestPositions[row.requestId], l = L10n.of(context);
    await _act(
      generation: generation,
      preflight: () async {
        final page = await _services.communities.joinRequestsExact(
          _target,
          cursor: cursor,
        );
        return page.items.any(
          (r) =>
              r.requestId == row.requestId &&
              r.userId == row.userId &&
              r.createdAt == row.createdAt &&
              r.message == row.message,
        );
      },
      action: () => _services.communities.decideJoinRequestExact(
        _target,
        row.requestId,
        approve: approve,
      ),
      success: approve
          ? l.communityModerationApproved
          : l.communityModerationDenied,
    );
  }

  String _banDisplay(BuildContext context, Map<String, dynamic> row) {
    final l = L10n.of(context);
    return [
      dateTimeOf(context, DateTime.parse(row['createdAt'] as String)),
      if (row['reason'] != null) row['reason'] as String,
      row['active'] == false
          ? l.communityModerationBanExpired
          : row['expiresAt'] == null
          ? l.communityModerationBanPermanent
          : l.communityModerationBanUntil(
              dateTimeOf(context, DateTime.parse(row['expiresAt'] as String)),
            ),
    ].join(' · ');
  }

  bool _banAmbiguous(
    BuildContext context,
    Map<String, dynamic> row,
    List<Map<String, dynamic>> rows,
  ) =>
      rows
          .where(
            (candidate) =>
                _banDisplay(context, candidate) == _banDisplay(context, row),
          )
          .length !=
      1;

  Future<void> _unban(Map<String, dynamic> row, int generation) async {
    if (!_valid(generation) ||
        !_bans.contains(row) ||
        _banAmbiguous(context, row, _bans)) {
      return;
    }
    final l = L10n.of(context), signal = _retirement;
    final visible = _banDisplay(context, row);
    // BanView carries a scoped identifier, but no authorized profile summary.
    // Do not fabricate a display name or expose the raw identifier.
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => ValueListenableBuilder<bool>(
        valueListenable: signal,
        builder: (context, retired, _) => AlertDialog(
          title: Text(
            retired || !_valid(generation)
                ? l.communitySettingsUnavailableTitle
                : row['active'] == true
                ? l.communityModerationUnban
                : l.communityModerationRemoveExpiredBan,
          ),
          content: retired || !_valid(generation)
              ? null
              : Text('${l.communityModerationUnbanConfirm}\n\n$visible'),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(false),
              child: Text(l.actionCancel),
            ),
            if (!retired && _valid(generation))
              TextButton(
                onPressed: () => Navigator.of(context).pop(true),
                child: Text(l.actionConfirm),
              ),
          ],
        ),
      ),
    );
    if (ok != true || !_valid(generation)) return;
    await _act(
      generation: generation,
      preflight: () async {
        final rows = await _services.communities.bansExact(_target);
        if (!mounted ||
            !_valid(generation) ||
            _banAmbiguous(context, row, rows)) {
          return false;
        }
        return rows.any(
          (r) =>
              r['userId'] == row['userId'] &&
              r['createdAt'] == row['createdAt'] &&
              r['expiresAt'] == row['expiresAt'] &&
              r['reason'] == row['reason'] &&
              r['active'] == row['active'],
        );
      },
      action: () =>
          _services.communities.unbanExact(_target, row['userId'] as String),
      success: l.communityModerationBanRemoved,
    );
  }

  String _actionLabel(L10n l, String action) => switch (action) {
    'MEMBER_REMOVED' => l.communityLogMemberRemoved,
    'MEMBER_BANNED' => l.communityLogMemberBanned,
    'MEMBER_UNBANNED' => l.communityLogMemberUnbanned,
    'ROLE_ASSIGNED' => l.communityLogRoleAssigned,
    'JOIN_REQUEST_APPROVED' => l.communityLogJoinApproved,
    'JOIN_REQUEST_DENIED' => l.communityLogJoinDenied,
    'RULE_ADDED' => l.communityLogRuleAdded,
    'RULE_UPDATED' => l.communityLogRuleUpdated,
    'RULE_REMOVED' => l.communityLogRuleRemoved,
    'ANNOUNCEMENT_POSTED' => l.communityLogAnnouncementPosted,
    'ANNOUNCEMENT_REMOVED' => l.communityLogAnnouncementRemoved,
    'SETTINGS_UPDATED' => l.communityLogSettingsUpdated,
    'OWNERSHIP_TRANSFERRED' => l.communityLogOwnershipTransferred,
    'POST_PINNED' => l.communityLogPostPinned,
    'POST_UNPINNED' => l.communityLogPostUnpinned,
    'POST_REMOVED' => l.communityLogPostRemoved,
    _ => l.communityModerationLogAction,
  };

  Widget _bounded(L10n l, List<Widget> children) => ListView(
    children: [
      Padding(
        padding: const EdgeInsets.all(Space.x16),
        child: Text(l.communityModerationBoundedWindow),
      ),
      ...children,
    ],
  );
  Widget _unavailable(Object error) =>
      ErrorStateView(error: error, onRetry: _busy ? null : _load);

  @override
  Widget build(BuildContext context) {
    final l = L10n.of(context), generation = _generation;
    final appBar = AppBar(title: Text(l.communitiesModeration));
    if (_retired) {
      return Scaffold(
        appBar: appBar,
        body: EmptyStateView(
          title: l.communitySettingsUnavailableTitle,
          message: l.communitySettingsUnavailableBody,
        ),
      );
    }
    if (_review) {
      return Scaffold(
        appBar: appBar,
        body: EmptyStateView(
          title: l.communitySettingsReviewTitle,
          message: l.communitySettingsReviewBody,
          action: OutlinedButton(
            onPressed: _busy ? null : _load,
            child: Text(l.actionRetry),
          ),
        ),
      );
    }
    if (_loading) return Scaffold(appBar: appBar, body: const LoadingState());
    if (_error != null) {
      return Scaffold(appBar: appBar, body: _unavailable(_error!));
    }
    return DefaultTabController(
      length: 4,
      child: Scaffold(
        appBar: AppBar(
          title: Text(l.communitiesModeration),
          actions: [
            IconButton(
              onPressed: _busy || _more ? null : _load,
              icon: const Icon(Icons.refresh),
              tooltip: l.actionRetry,
            ),
          ],
          bottom: TabBar(
            isScrollable: true,
            tabs: [
              Tab(text: l.profilePosts),
              Tab(text: l.requestsTitle),
              Tab(text: l.communityModerationTabBans),
              Tab(text: l.communityModerationTabLog),
            ],
          ),
        ),
        body: TabBarView(
          children: [
            _pendingError != null
                ? _unavailable(_pendingError!)
                : _pending.isEmpty
                ? EmptyStateView(
                    title: l.communityModerationPostsEmptyTitle,
                    message: l.communityModerationPostsEmptyBody,
                    icon: Icons.fact_check_outlined,
                  )
                : _bounded(l, [
                    for (final row in _pending)
                      Column(
                        children: [
                          PostCard(
                            post: row,
                            isDetail: true,
                            privateScopeCurrent: () =>
                                _valid(generation) && _pending.contains(row),
                            privateScopeRetired: _retirement,
                            onChanged: () {},
                          ),
                          Padding(
                            padding: const EdgeInsetsDirectional.fromSTEB(
                              Space.x16,
                              0,
                              Space.x16,
                              Space.x16,
                            ),
                            child: Row(
                              children: [
                                Expanded(
                                  child: FilledButton(
                                    onPressed: _busy
                                        ? null
                                        : () => _postDecision(
                                            row,
                                            generation,
                                            true,
                                          ),
                                    child: Text(l.communityModerationApprove),
                                  ),
                                ),
                                const SizedBox(width: Space.x8),
                                Expanded(
                                  child: OutlinedButton(
                                    onPressed: _busy
                                        ? null
                                        : () => _postDecision(
                                            row,
                                            generation,
                                            false,
                                          ),
                                    child: Text(l.communityModerationReject),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                  ]),
            _requestError != null
                ? _unavailable(_requestError!)
                : _requests.isEmpty && _next == null
                ? EmptyStateView(
                    title: l.communityModerationRequestsEmptyTitle,
                    message: l.communityModerationRequestsEmptyBody,
                    icon: Icons.person_add_alt_outlined,
                  )
                : ListView(
                    children: [
                      for (final row in _requests)
                        ListTile(
                          leading: Avatar(
                            label:
                                row.displayName ??
                                row.handle ??
                                l.communityModerationBannedAccount,
                            seed: row.userId,
                          ),
                          title: Text(
                            row.displayName ??
                                row.handle ??
                                l.communityModerationBannedAccount,
                          ),
                          subtitle: Text(
                            [
                              if (row.handle != null) '@${row.handle}',
                              relativeTimeOf(context, row.createdAt),
                              if (row.message != null) row.message!,
                            ].where((s) => s.isNotEmpty).join(' · '),
                          ),
                          trailing: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              IconButton(
                                onPressed: _busy || _more
                                    ? null
                                    : () =>
                                          _joinDecision(row, generation, true),
                                icon: const Icon(Icons.check),
                                color: context.colors.success,
                                tooltip: l.communityModerationApprove,
                              ),
                              IconButton(
                                onPressed: _busy || _more
                                    ? null
                                    : () =>
                                          _joinDecision(row, generation, false),
                                icon: const Icon(Icons.close),
                                color: context.colors.danger,
                                tooltip: l.communityModerationDeny,
                              ),
                            ],
                          ),
                        ),
                      if (_next != null)
                        Padding(
                          padding: const EdgeInsets.all(Space.x16),
                          child: OutlinedButton(
                            onPressed: _busy || _more ? null : _loadMore,
                            child: Text(
                              _moreError != null
                                  ? l.stateLoadMoreFailed
                                  : l.communityModerationMoreRequests,
                            ),
                          ),
                        ),
                      if (_more) const LoadingState(),
                    ],
                  ),
            _banError != null
                ? _unavailable(_banError!)
                : _bans.isEmpty
                ? EmptyStateView(
                    title: l.communityModerationBansEmptyTitle,
                    message: l.communityModerationBansEmptyBody,
                    icon: Icons.gavel_outlined,
                  )
                : _bounded(l, [
                    for (final row in _bans)
                      ListTile(
                        leading: const Icon(Icons.gavel_outlined),
                        title: Text(l.communityModerationBannedAccount),
                        subtitle: Text(
                          _banAmbiguous(context, row, _bans)
                              ? '${_banDisplay(context, row)} · ${l.communityModerationBanAmbiguous}'
                              : _banDisplay(context, row),
                        ),
                        trailing: TextButton(
                          onPressed: _busy || _banAmbiguous(context, row, _bans)
                              ? null
                              : () => _unban(row, generation),
                          child: Text(
                            row['active'] == true
                                ? l.communityModerationUnban
                                : l.communityModerationRemoveExpiredBan,
                          ),
                        ),
                      ),
                  ]),
            _logError != null
                ? _unavailable(_logError!)
                : _log.isEmpty
                ? EmptyStateView(
                    title: l.communityModerationLogEmptyTitle,
                    message: l.communityModerationLogEmptyBody,
                    icon: Icons.history,
                  )
                : _bounded(l, [
                    for (final row in _log)
                      ListTile(
                        dense: true,
                        leading: Icon(
                          Icons.circle,
                          size: 8,
                          color: context.colors.textSubtle,
                        ),
                        title: Text(_actionLabel(l, row['action'] as String)),
                        subtitle: Text(
                          [
                            relativeTimeOf(
                              context,
                              DateTime.tryParse(row['createdAt'] as String),
                            ),
                            if (row['reason'] != null) row['reason'] as String,
                          ].where((s) => s.isNotEmpty).join(' · '),
                        ),
                      ),
                  ]),
          ],
        ),
      ),
    );
  }
}
