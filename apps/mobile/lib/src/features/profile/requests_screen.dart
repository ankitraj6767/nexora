import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/user_summary.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../services/social_service.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// Friend requests and follow requests, incoming and outgoing.
///
/// Four lists on one screen because they are one question — "who is waiting on me, and who am I waiting
/// on" — and splitting them across tabs hides the outgoing ones, which is where a user goes to cancel a
/// request they regret.
class RequestsScreen extends StatefulWidget {
  const RequestsScreen({super.key});

  @override
  State<RequestsScreen> createState() => _RequestsScreenState();
}

typedef _InboxScope = ({
  Services services,
  String actor,
  int epoch,
  int session,
});

class _RequestsScreenState extends State<RequestsScreen> {
  List<FriendRequest> _incoming = const [];
  List<FriendRequest> _outgoing = const [];
  Map<String, UserSummary> _incomingPeople = const {};
  Map<String, UserSummary> _outgoingPeople = const {};
  List<FollowRequest> _follows = const [];
  Map<String, UserSummary> _followPeople = const {};
  _InboxScope? _verifiedIncomingScope;
  _InboxScope? _verifiedOutgoingScope;
  _InboxScope? _verifiedFollowScope;
  _InboxScope? _loadingIncomingScope;
  _InboxScope? _loadingOutgoingScope;
  _InboxScope? _loadingFollowScope;
  _InboxScope? _observedScope;
  bool _incomingLoading = false, _incomingLoadingMore = false;
  bool _outgoingLoading = false, _outgoingLoadingMore = false;
  bool _followLoading = false, _followLoadingMore = false;
  bool _followSummariesVerified = false;
  int _incomingRead = 0, _outgoingRead = 0, _followRead = 0;
  String? _incomingCursor;
  Object? _incomingError;
  bool _incomingRestartRequired = false;
  final _incomingSeenCursors = <String>{};
  String? _outgoingCursor;
  Object? _outgoingError;
  bool _outgoingRestartRequired = false;
  final _outgoingSeenCursors = <String>{};
  String? _followCursor;
  Object? _followError;
  bool _followRestartRequired = false;
  final _followSeenCursors = <String>{};
  final _busy = <String>{};
  late final Services _services;
  StreamSubscription<void>? _credentials;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _observedScope = _currentInboxScope();
    _services.session.addListener(_retireScope);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _retireScope(),
    );
    _load();
  }

  @override
  void dispose() {
    _services.session.removeListener(_retireScope);
    _credentials?.cancel();
    super.dispose();
  }

  _InboxScope? _currentInboxScope() {
    final actor = _services.session.profileCacheOwner;
    if (actor == null ||
        _services.session.status != AuthStatus.signedIn ||
        !_services.session.isValidated ||
        !_services.api.hasSession) {
      return null;
    }
    return (
      services: _services,
      actor: actor,
      epoch: _services.api.credentialEpoch,
      session: _services.api.sessionGeneration,
    );
  }

  void _clearIncomingProjection() {
    _verifiedIncomingScope = null;
    _incoming = const [];
    _incomingPeople = const {};
    _incomingCursor = null;
    _incomingSeenCursors.clear();
    _incomingRestartRequired = false;
    _incomingError = null;
  }

  void _clearOutgoingProjection() {
    _verifiedOutgoingScope = null;
    _outgoing = const [];
    _outgoingPeople = const {};
    _outgoingCursor = null;
    _outgoingSeenCursors.clear();
    _outgoingRestartRequired = false;
    _outgoingError = null;
  }

  void _clearFollowProjection() {
    _verifiedFollowScope = null;
    _follows = const [];
    _followPeople = const {};
    _followSummariesVerified = false;
    _followCursor = null;
    _followSeenCursors.clear();
    _followRestartRequired = false;
    _followError = null;
  }

  void _retireScope() {
    if (!mounted || _observedScope == _currentInboxScope()) return;
    _observedScope = _currentInboxScope();
    _incomingRead++;
    _outgoingRead++;
    _followRead++;
    setState(() {
      _clearIncomingProjection();
      _clearOutgoingProjection();
      _clearFollowProjection();
      _loadingIncomingScope = null;
      _loadingOutgoingScope = null;
      _loadingFollowScope = null;
      _incomingLoading = false;
      _incomingLoadingMore = false;
      _outgoingLoading = false;
      _outgoingLoadingMore = false;
      _followLoading = false;
      _followLoadingMore = false;
      _busy.clear();
    });
  }

  Future<void> _load({bool afterDecision = false}) async {
    _observedScope = _currentInboxScope();
    await Future.wait([
      _loadIncoming(forceFresh: afterDecision),
      _loadOutgoing(forceFresh: afterDecision),
      _loadFollows(forceFresh: afterDecision),
    ]);
  }

  Future<Map<String, UserSummary>> _hydrateFriends(
    _InboxScope scope,
    List<FriendRequest> rows,
    bool Function() current,
  ) async {
    if (rows.isEmpty) return const {};
    if (!current()) throw const FormatException('Friend request scope retired');
    final people = await scope.services.profiles.followInboxSummaries({
      for (final row in rows) row.userId,
    });
    if (!current() || people == null) {
      throw const FormatException('Unconfirmed friend request identities');
    }
    return people;
  }

  bool _overlap(List<FriendRequest> a, List<FriendRequest> b) {
    final users = a.map((row) => row.userId).toSet();
    final requests = a.map((row) => row.requestId).toSet();
    return b.any(
      (row) => users.contains(row.userId) || requests.contains(row.requestId),
    );
  }

  // Preserve the prior joint contradictory-direction guard, without making
  // ordinary failures in one section hide the other independent section.
  void _retireContradictoryFriends() {
    _incomingRead++;
    _outgoingRead++;
    setState(() {
      _clearIncomingProjection();
      _clearOutgoingProjection();
      _incomingLoading = false;
      _incomingLoadingMore = false;
      _outgoingLoading = false;
      _outgoingLoadingMore = false;
    });
  }

  bool _definitiveUnavailable(Object error) =>
      error is ApiException && (error.isForbidden || error.isNotFound);

  Future<void> _loadIncoming({bool forceFresh = false}) async {
    final scope = _currentInboxScope();
    final preserve =
        !forceFresh &&
        scope != null &&
        scope == _verifiedIncomingScope &&
        _incomingRestartRequired;
    if (preserve && _incomingLoadingMore) return;
    final read = ++_incomingRead;
    setState(() {
      if (!preserve) _clearIncomingProjection();
      _incomingLoading = scope != null && !preserve;
      _incomingLoadingMore = preserve;
      _loadingIncomingScope = scope;
    });
    if (scope == null) return;
    bool current() =>
        mounted && read == _incomingRead && scope == _currentInboxScope();
    try {
      final page = await scope.services.social.readOwnIncomingFriendRequestPage(
        scope.actor,
        scopeCurrent: current,
      );
      if (!current()) return;
      final people = await _hydrateFriends(scope, page.items, current);
      if (!current()) return;
      if (_verifiedOutgoingScope == scope && _overlap(page.items, _outgoing)) {
        _retireContradictoryFriends();
        return;
      }
      setState(() {
        _verifiedIncomingScope = scope;
        _incoming = page.items;
        _incomingPeople = people;
        _incomingCursor = page.nextCursor;
        _incomingSeenCursors.clear();
        if (_incomingCursor != null) _incomingSeenCursors.add(_incomingCursor!);
        _incomingError = null;
        _incomingRestartRequired = false;
        _incomingLoading = false;
        _incomingLoadingMore = false;
      });
    } catch (error) {
      if (!current()) return;
      setState(() {
        if (!preserve || _definitiveUnavailable(error)) {
          _clearIncomingProjection();
        }
        _incomingError = error;
        _incomingLoading = false;
        _incomingLoadingMore = false;
      });
    }
  }

  Future<void> _loadIncomingMore() async {
    final scope = _currentInboxScope(), cursor = _incomingCursor;
    final read = _incomingRead;
    if (scope == null ||
        scope != _verifiedIncomingScope ||
        cursor == null ||
        _incomingLoading ||
        _incomingLoadingMore ||
        _incomingRestartRequired) {
      return;
    }
    bool current() =>
        mounted &&
        read == _incomingRead &&
        scope == _currentInboxScope() &&
        scope == _verifiedIncomingScope &&
        cursor == _incomingCursor;
    setState(() {
      _incomingLoadingMore = true;
      _incomingError = null;
    });
    try {
      final page = await scope.services.social.readOwnIncomingFriendRequestPage(
        scope.actor,
        cursor: cursor,
        scopeCurrent: current,
      );
      if (!current()) return;
      if ((page.nextCursor != null &&
              _incomingSeenCursors.contains(page.nextCursor)) ||
          _overlap(_incoming, page.items) ||
          (_incoming.isNotEmpty &&
              page.items.isNotEmpty &&
              !SocialService.signedFriendRequestOlder(
                _incoming.last,
                page.items.first,
              ))) {
        throw const FormatException(
          'Inconsistent incoming friend request continuation',
        );
      }
      final people = await _hydrateFriends(scope, page.items, current);
      if (!current()) return;
      if (_verifiedOutgoingScope == scope && _overlap(page.items, _outgoing)) {
        _retireContradictoryFriends();
        return;
      }
      setState(() {
        _incoming = [..._incoming, ...page.items];
        _incomingPeople = {..._incomingPeople, ...people};
        _incomingCursor = page.nextCursor;
        if (_incomingCursor != null) _incomingSeenCursors.add(_incomingCursor!);
        _incomingLoadingMore = false;
      });
    } catch (error) {
      if (!current()) return;
      setState(() {
        _incomingLoadingMore = false;
        if (_definitiveUnavailable(error)) {
          _clearIncomingProjection();
        } else if (error is ApiException &&
            error.status == 400 &&
            error.code == 'INVALID_CURSOR') {
          _incomingCursor = null;
          _incomingRestartRequired = true;
        }
        _incomingError = error;
      });
    }
  }

  Future<void> _loadOutgoing({bool forceFresh = false}) async {
    final scope = _currentInboxScope();
    final preserve =
        !forceFresh &&
        scope != null &&
        scope == _verifiedOutgoingScope &&
        _outgoingRestartRequired;
    if (preserve && _outgoingLoadingMore) return;
    final read = ++_outgoingRead;
    setState(() {
      if (!preserve) _clearOutgoingProjection();
      _outgoingLoading = scope != null && !preserve;
      _outgoingLoadingMore = preserve;
      _loadingOutgoingScope = scope;
    });
    if (scope == null) return;
    bool current() =>
        mounted && read == _outgoingRead && scope == _currentInboxScope();
    try {
      final page = await scope.services.social.readOwnOutgoingFriendRequestPage(
        scope.actor,
        scopeCurrent: current,
      );
      if (!current()) return;
      final people = await _hydrateFriends(scope, page.items, current);
      if (!current()) return;
      if (_verifiedIncomingScope == scope && _overlap(page.items, _incoming)) {
        _retireContradictoryFriends();
        return;
      }
      setState(() {
        _verifiedOutgoingScope = scope;
        _outgoing = page.items;
        _outgoingPeople = people;
        _outgoingCursor = page.nextCursor;
        _outgoingSeenCursors.clear();
        if (_outgoingCursor != null) _outgoingSeenCursors.add(_outgoingCursor!);
        _outgoingError = null;
        _outgoingRestartRequired = false;
        _outgoingLoading = false;
        _outgoingLoadingMore = false;
      });
    } catch (error) {
      if (!current()) return;
      setState(() {
        if (!preserve || _definitiveUnavailable(error)) {
          _clearOutgoingProjection();
        }
        _outgoingError = error;
        _outgoingLoading = false;
        _outgoingLoadingMore = false;
      });
    }
  }

  Future<void> _loadOutgoingMore() async {
    final scope = _currentInboxScope(), cursor = _outgoingCursor;
    final read = _outgoingRead;
    if (scope == null ||
        scope != _verifiedOutgoingScope ||
        cursor == null ||
        _outgoingLoading ||
        _outgoingLoadingMore ||
        _outgoingRestartRequired) {
      return;
    }
    bool current() =>
        mounted &&
        read == _outgoingRead &&
        scope == _currentInboxScope() &&
        scope == _verifiedOutgoingScope &&
        cursor == _outgoingCursor;
    setState(() {
      _outgoingLoadingMore = true;
      _outgoingError = null;
    });
    try {
      final page = await scope.services.social.readOwnOutgoingFriendRequestPage(
        scope.actor,
        cursor: cursor,
        scopeCurrent: current,
      );
      if (!current()) return;
      if ((page.nextCursor != null &&
              _outgoingSeenCursors.contains(page.nextCursor)) ||
          _overlap(_outgoing, page.items) ||
          (_outgoing.isNotEmpty &&
              page.items.isNotEmpty &&
              !SocialService.signedFriendRequestOlder(
                _outgoing.last,
                page.items.first,
              ))) {
        throw const FormatException(
          'Inconsistent outgoing friend request continuation',
        );
      }
      final people = await _hydrateFriends(scope, page.items, current);
      if (!current()) return;
      if (_verifiedIncomingScope == scope && _overlap(page.items, _incoming)) {
        _retireContradictoryFriends();
        return;
      }
      setState(() {
        _outgoing = [..._outgoing, ...page.items];
        _outgoingPeople = {..._outgoingPeople, ...people};
        _outgoingCursor = page.nextCursor;
        if (_outgoingCursor != null) _outgoingSeenCursors.add(_outgoingCursor!);
        _outgoingLoadingMore = false;
      });
    } catch (error) {
      if (!current()) return;
      setState(() {
        _outgoingLoadingMore = false;
        if (_definitiveUnavailable(error)) {
          _clearOutgoingProjection();
        } else if (error is ApiException &&
            error.status == 400 &&
            error.code == 'INVALID_CURSOR') {
          _outgoingCursor = null;
          _outgoingRestartRequired = true;
        }
        _outgoingError = error;
      });
    }
  }

  Future<Map<String, UserSummary>> _hydrateFollows(
    _InboxScope scope,
    List<FollowRequest> rows,
    bool Function() current,
  ) async {
    if (rows.isEmpty) return const {};
    if (!current()) throw const FormatException('Follow request scope retired');
    final people = await scope.services.profiles.followInboxSummaries({
      for (final row in rows) row.userId,
    });
    if (!current() || people == null) {
      throw const FormatException('Unconfirmed follow request identities');
    }
    return people;
  }

  Future<void> _loadFollows({bool forceFresh = false}) async {
    final scope = _currentInboxScope();
    final preserve =
        !forceFresh &&
        scope != null &&
        scope == _verifiedFollowScope &&
        _followRestartRequired;
    if (preserve && _followLoadingMore) return;
    final read = ++_followRead;
    setState(() {
      if (!preserve) _clearFollowProjection();
      _followLoading = scope != null && !preserve;
      _followLoadingMore = preserve;
      _loadingFollowScope = scope;
    });
    if (scope == null) return;
    bool current() =>
        mounted && read == _followRead && scope == _currentInboxScope();
    try {
      final page = await scope.services.social.readOwnPendingFollowRequestPage(
        scope.actor,
        scopeCurrent: current,
      );
      if (!current()) return;
      final people = await _hydrateFollows(scope, page.items, current);
      if (!current()) return;
      setState(() {
        _verifiedFollowScope = scope;
        _followSummariesVerified = true;
        _follows = page.items;
        _followPeople = people;
        _followCursor = page.nextCursor;
        _followSeenCursors.clear();
        if (_followCursor != null) _followSeenCursors.add(_followCursor!);
        _followError = null;
        _followRestartRequired = false;
        _followLoading = false;
        _followLoadingMore = false;
      });
    } catch (error) {
      if (!current()) return;
      setState(() {
        if (!preserve || _definitiveUnavailable(error)) {
          _clearFollowProjection();
        }
        _followError = error;
        _followLoading = false;
        _followLoadingMore = false;
      });
    }
  }

  Future<void> _loadFollowsMore() async {
    final scope = _currentInboxScope(), cursor = _followCursor;
    final read = _followRead;
    if (scope == null ||
        scope != _verifiedFollowScope ||
        cursor == null ||
        _followLoading ||
        _followLoadingMore ||
        _followRestartRequired) {
      return;
    }
    bool current() =>
        mounted &&
        read == _followRead &&
        scope == _currentInboxScope() &&
        scope == _verifiedFollowScope &&
        cursor == _followCursor;
    setState(() {
      _followLoadingMore = true;
      _followError = null;
    });
    try {
      final page = await scope.services.social.readOwnPendingFollowRequestPage(
        scope.actor,
        cursor: cursor,
        scopeCurrent: current,
      );
      if (!current()) return;
      if ((page.nextCursor != null &&
              _followSeenCursors.contains(page.nextCursor)) ||
          page.items.any(
            (row) => _follows.any(
              (old) => old.followId == row.followId || old.userId == row.userId,
            ),
          ) ||
          (_follows.isNotEmpty &&
              page.items.isNotEmpty &&
              !SocialService.signedFollowRequestOlder(
                _follows.last,
                page.items.first,
              ))) {
        throw const FormatException(
          'Inconsistent pending follow request continuation',
        );
      }
      final people = await _hydrateFollows(scope, page.items, current);
      if (!current()) return;
      setState(() {
        _follows = [..._follows, ...page.items];
        _followPeople = {..._followPeople, ...people};
        _followCursor = page.nextCursor;
        if (_followCursor != null) _followSeenCursors.add(_followCursor!);
        _followLoadingMore = false;
      });
    } catch (error) {
      if (!current()) return;
      setState(() {
        _followLoadingMore = false;
        if (_definitiveUnavailable(error)) {
          _clearFollowProjection();
        } else if (error is ApiException &&
            error.status == 400 &&
            error.code == 'INVALID_CURSOR') {
          _followCursor = null;
          _followRestartRequired = true;
        }
        _followError = error;
      });
    }
  }

  Future<void> _actFollow(
    FollowRequest row,
    _InboxScope scope,
    Future<void> Function() action,
    String success,
  ) async {
    if (scope != _currentInboxScope() ||
        scope != _verifiedFollowScope ||
        !_followSummariesVerified ||
        !_follows.contains(row) ||
        _busy.contains(row.followId)) {
      return;
    }
    await _act(row.followId, scope, action, success);
  }

  Future<void> _actFriend(
    FriendRequest row,
    _InboxScope scope,
    Future<void> Function() action,
    String success, {
    required bool incoming,
  }) async {
    if (scope != _currentInboxScope() ||
        scope != (incoming ? _verifiedIncomingScope : _verifiedOutgoingScope) ||
        !(incoming ? _incoming : _outgoing).contains(row) ||
        _busy.contains(row.requestId)) {
      return;
    }
    await _act(row.requestId, scope, action, success);
  }

  Future<void> _act(
    String key,
    _InboxScope scope,
    Future<void> Function() action,
    String success,
  ) async {
    bool current() => mounted && scope == _currentInboxScope();
    if (!current()) return;
    setState(() => _busy.add(key));
    try {
      await action();
      if (!current()) return;
      await _load(afterDecision: true);
      if (mounted && current()) showMessage(context, success);
    } catch (error) {
      if (mounted && current()) {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (current()) setState(() => _busy.remove(key));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final scope = _currentInboxScope();
    final verifiedIncoming = scope != null && scope == _verifiedIncomingScope;
    final verifiedOutgoing = scope != null && scope == _verifiedOutgoingScope;
    final verifiedFollows =
        scope != null &&
        scope == _verifiedFollowScope &&
        _followSummariesVerified;
    final incomingContinuation =
        _incomingCursor != null || _incomingRestartRequired;
    final outgoingContinuation =
        _outgoingCursor != null || _outgoingRestartRequired;
    final followContinuation = _followCursor != null || _followRestartRequired;
    final isEmpty =
        verifiedIncoming &&
        verifiedOutgoing &&
        verifiedFollows &&
        _incoming.isEmpty &&
        !incomingContinuation &&
        _outgoing.isEmpty &&
        !outgoingContinuation &&
        _follows.isEmpty &&
        !followContinuation;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.requestsTitle)),
      body: isEmpty
          ? EmptyStateView(
              title: l10n.requestsNone,
              message: l10n.followRequestsEmptyBody,
              icon: Icons.person_add_alt_outlined,
            )
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                children: [
                  if (!verifiedIncoming ||
                      _incoming.isNotEmpty ||
                      incomingContinuation)
                    _SectionHeader(label: l10n.requestsFriends),
                  if (_incomingLoading && scope == _loadingIncomingScope)
                    const Center(child: CircularProgressIndicator())
                  else if (!verifiedIncoming)
                    _retryRow(
                      'friend-requests-retry',
                      scope == null ? null : _loadIncoming,
                      l10n,
                    )
                  else ...[
                    for (final request in _incoming)
                      _friendRow(request, scope, l10n, incoming: true),
                    if (_incomingLoadingMore)
                      const PaginationFooter(isLoading: true)
                    else if (_incomingRestartRequired)
                      Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: Space.x16,
                        ),
                        child: Column(
                          children: [
                            Text(
                              describeError(_incomingError!),
                              textAlign: TextAlign.center,
                            ),
                            TextButton.icon(
                              key: const Key('friend-incoming-reload'),
                              onPressed: _loadIncoming,
                              icon: const Icon(Icons.refresh),
                              label: Text(l10n.communityOwnPendingRefresh),
                            ),
                          ],
                        ),
                      )
                    else if (_incomingError != null)
                      PaginationFooter(
                        isLoading: false,
                        error: _incomingError,
                        onRetry: _loadIncomingMore,
                      )
                    else if (_incomingCursor != null)
                      Center(
                        child: TextButton(
                          key: const Key('friend-incoming-load-more'),
                          onPressed: _loadIncomingMore,
                          child: Text(l10n.ownListLoadMore),
                        ),
                      ),
                  ],
                  if (!verifiedFollows ||
                      _follows.isNotEmpty ||
                      followContinuation)
                    _SectionHeader(label: l10n.requestsFollows),
                  if (_followLoading && scope == _loadingFollowScope)
                    const Center(child: CircularProgressIndicator())
                  else if (!verifiedFollows)
                    _retryRow(
                      'follow-requests-retry',
                      scope == null ? null : _loadFollows,
                      l10n,
                    )
                  else ...[
                    for (final request in _follows)
                      _followRow(request, scope, l10n),
                    if (_followLoadingMore)
                      const PaginationFooter(isLoading: true)
                    else if (_followRestartRequired)
                      Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: Space.x16,
                        ),
                        child: Column(
                          children: [
                            Text(
                              describeError(_followError!),
                              textAlign: TextAlign.center,
                            ),
                            TextButton.icon(
                              key: const Key('follow-reload'),
                              onPressed: _loadFollows,
                              icon: const Icon(Icons.refresh),
                              label: Text(l10n.communityOwnPendingRefresh),
                            ),
                          ],
                        ),
                      )
                    else if (_followError != null)
                      PaginationFooter(
                        isLoading: false,
                        error: _followError,
                        onRetry: _loadFollowsMore,
                      )
                    else if (_followCursor != null)
                      Center(
                        child: TextButton(
                          key: const Key('follow-load-more'),
                          onPressed: _loadFollowsMore,
                          child: Text(l10n.ownListLoadMore),
                        ),
                      ),
                  ],
                  if (!verifiedOutgoing ||
                      _outgoing.isNotEmpty ||
                      outgoingContinuation)
                    _SectionHeader(label: l10n.followRequestsSent),
                  if (_outgoingLoading && scope == _loadingOutgoingScope)
                    const Center(child: CircularProgressIndicator())
                  else if (!verifiedOutgoing)
                    _retryRow(
                      'outgoing-friend-requests-retry',
                      scope == null ? null : _loadOutgoing,
                      l10n,
                    )
                  else ...[
                    for (final request in _outgoing)
                      _friendRow(request, scope, l10n, incoming: false),
                    if (_outgoingLoadingMore)
                      const PaginationFooter(isLoading: true)
                    else if (_outgoingRestartRequired)
                      Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: Space.x16,
                        ),
                        child: Column(
                          children: [
                            Text(
                              describeError(_outgoingError!),
                              textAlign: TextAlign.center,
                            ),
                            TextButton.icon(
                              key: const Key('friend-outgoing-reload'),
                              onPressed: _loadOutgoing,
                              icon: const Icon(Icons.refresh),
                              label: Text(l10n.communityOwnPendingRefresh),
                            ),
                          ],
                        ),
                      )
                    else if (_outgoingError != null)
                      PaginationFooter(
                        isLoading: false,
                        error: _outgoingError,
                        onRetry: _loadOutgoingMore,
                      )
                    else if (_outgoingCursor != null)
                      Center(
                        child: TextButton(
                          key: const Key('friend-outgoing-load-more'),
                          onPressed: _loadOutgoingMore,
                          child: Text(l10n.ownListLoadMore),
                        ),
                      ),
                  ],
                  const SizedBox(height: Space.x24),
                ],
              ),
            ),
    );
  }

  Widget _retryRow(String key, VoidCallback? retry, L10n l10n) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Padding(
        padding: const EdgeInsets.symmetric(horizontal: Space.x16),
        child: Text(l10n.stateErrorGeneric),
      ),
      TextButton(
        key: Key(key),
        onPressed: retry,
        child: Text(l10n.actionRetry),
      ),
    ],
  );

  Widget _friendRow(
    FriendRequest row,
    _InboxScope scope,
    L10n l10n, {
    required bool incoming,
  }) {
    final identity = (incoming ? _incomingPeople : _outgoingPeople)[row.userId];
    return _RequestRow(
      key: ValueKey(
        'friend-${incoming ? 'incoming' : 'outgoing'}-${row.requestId}',
      ),
      title: identity?.title ?? l10n.ownListUnavailable,
      seed: row.userId,
      handle: identity?.handle,
      note: identity != null && incoming ? row.note : null,
      canOpenProfile: identity != null,
      busy: _busy.contains(row.requestId),
      // The owner has authority to decline/cancel a masked edge, but accepting
      // an unidentified person is not an informed decision.
      primaryLabel: incoming && identity != null ? l10n.requestsAccept : null,
      onPrimary: incoming && identity != null
          ? () => _actFriend(
              row,
              scope,
              () => scope.services.social.acceptFriendRequest(row.requestId),
              l10n.followRequestsNowFriends,
              incoming: true,
            )
          : null,
      secondaryLabel: incoming ? l10n.requestsDecline : l10n.actionCancel,
      onSecondary: () => _actFriend(
        row,
        scope,
        () => incoming
            ? scope.services.social.declineFriendRequest(row.requestId)
            : scope.services.social.cancelFriendRequest(row.requestId),
        incoming ? l10n.followRequestsDeclined : l10n.followRequestsCancelled,
        incoming: incoming,
      ),
    );
  }

  Widget _followRow(FollowRequest row, _InboxScope scope, L10n l10n) {
    final identity = _followPeople[row.userId];
    return _RequestRow(
      key: ValueKey('follow-${row.followId}'),
      title: identity?.title ?? l10n.ownListUnavailable,
      seed: row.userId,
      handle: identity?.handle,
      canOpenProfile: identity != null,
      busy: _busy.contains(row.followId),
      // Verified pending follow decisions remain independent of profile visibility.
      primaryLabel: l10n.communityModerationApprove,
      onPrimary: () => _actFollow(
        row,
        scope,
        () => scope.services.social.approveFollowRequest(row.followId),
        l10n.communityModerationApproved,
      ),
      secondaryLabel: l10n.communityModerationDeny,
      onSecondary: () => _actFollow(
        row,
        scope,
        () => scope.services.social.denyFollowRequest(row.followId),
        l10n.communityModerationDenied,
      ),
    );
  }
}

class _SectionHeader extends StatelessWidget {
  const _SectionHeader({required this.label});

  final String label;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return Padding(
      padding: const EdgeInsetsDirectional.fromSTEB(
        Space.x16,
        Space.x20,
        Space.x16,
        Space.x8,
      ),
      child: Text(
        label,
        style: TextStyle(
          color: colors.textSubtle,
          fontSize: 11,
          fontWeight: FontWeight.w600,
          letterSpacing: 0.6,
        ),
      ),
    );
  }
}

class _RequestRow extends StatelessWidget {
  const _RequestRow({
    super.key,
    required this.title,
    required this.seed,
    this.handle,
    this.note,
    this.canOpenProfile = true,
    required this.busy,
    this.primaryLabel,
    this.onPrimary,
    this.secondaryLabel,
    this.onSecondary,
  });

  final String title;
  final String seed;
  final String? handle;
  final String? note;
  final bool canOpenProfile;
  final bool busy;
  final String? primaryLabel;
  final VoidCallback? onPrimary;
  final String? secondaryLabel;
  final VoidCallback? onSecondary;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: Space.x16,
        vertical: Space.x12,
      ),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      child: Row(
        children: [
          if (canOpenProfile)
            GestureDetector(
              onTap: () => context.push('/u/${handle ?? seed}'),
              child: Avatar(label: title, seed: seed),
            )
          else
            Avatar(label: title, seed: seed),
          const SizedBox(width: Space.x12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: const TextStyle(
                    fontWeight: FontWeight.w600,
                    fontSize: 14,
                  ),
                  overflow: TextOverflow.ellipsis,
                ),
                if (handle != null)
                  Text(
                    '@$handle',
                    style: TextStyle(color: colors.textMuted, fontSize: 12),
                    overflow: TextOverflow.ellipsis,
                  ),
                if (note != null && note!.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: Space.x4),
                    child: Text(
                      note!,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        color: colors.textMuted,
                        fontSize: 12,
                        height: 1.3,
                      ),
                    ),
                  ),
              ],
            ),
          ),
          if (busy)
            const Padding(
              padding: EdgeInsets.symmetric(horizontal: Space.x12),
              child: SizedBox(
                width: 18,
                height: 18,
                child: CircularProgressIndicator(strokeWidth: 2),
              ),
            )
          else ...[
            if (primaryLabel != null)
              FilledButton(
                onPressed: onPrimary,
                style: FilledButton.styleFrom(
                  minimumSize: const Size(0, 34),
                  padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                  textStyle: const TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                child: Text(primaryLabel!),
              ),
            if (secondaryLabel != null) ...[
              const SizedBox(width: Space.x6),
              OutlinedButton(
                onPressed: onSecondary,
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size(0, 34),
                  padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                  textStyle: const TextStyle(fontSize: 13),
                ),
                child: Text(secondaryLabel!),
              ),
            ],
          ],
        ],
      ),
    );
  }
}
