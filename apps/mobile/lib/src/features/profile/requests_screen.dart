import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/user_summary.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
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

typedef _InboxScope = ({Services services, String actor, int epoch});

class _RequestsScreenState extends State<RequestsScreen> {
  List<FriendRequest> _incoming = const [];
  List<FriendRequest> _outgoing = const [];
  Map<String, UserSummary> _friendPeople = const {};
  List<FollowRequest> _follows = const [];
  Map<String, UserSummary> _followPeople = const {};
  _InboxScope? _verifiedFriendScope;
  _InboxScope? _verifiedFollowScope;
  _InboxScope? _loadingFriendScope;
  _InboxScope? _loadingFollowScope;
  _InboxScope? _observedScope;
  bool _friendLoading = false;
  bool _followLoading = false;
  bool _friendSummariesVerified = false;
  bool _followSummariesVerified = false;
  int _friendRead = 0;
  int _followRead = 0;
  final _busy = <String>{};
  late final Services _services;
  StreamSubscription<void>? _credentials;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _observedScope = _currentInboxScope();
    _services.session.addListener(_retireScope);
    _credentials = _services.api.credentialEpochChanges.listen((_) => _retireScope());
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
    if (actor == null || _services.session.status != AuthStatus.signedIn ||
        !_services.session.isValidated || !_services.api.hasSession) {
      return null;
    }
    return (services: _services, actor: actor, epoch: _services.api.credentialEpoch);
  }

  void _retireScope() {
    if (!mounted || _observedScope == _currentInboxScope()) return;
    _observedScope = _currentInboxScope();
    _friendRead++;
    _followRead++;
    setState(() {
      _verifiedFriendScope = null;
      _verifiedFollowScope = null;
      _loadingFriendScope = null;
      _loadingFollowScope = null;
      _friendLoading = false;
      _followLoading = false;
      _friendSummariesVerified = false;
      _followSummariesVerified = false;
      _incoming = const [];
      _outgoing = const [];
      _follows = const [];
      _friendPeople = const {};
      _followPeople = const {};
      _busy.clear();
    });
  }

  Future<void> _load() async {
    _observedScope = _currentInboxScope();
    await Future.wait([_loadFriends(), _loadFollows()]);
  }

  Future<void> _loadFriends() async {
    final scope = _currentInboxScope();
    final read = ++_friendRead;
    setState(() {
      _friendLoading = scope != null;
      _loadingFriendScope = scope;
      _verifiedFriendScope = null;
      _incoming = const [];
      _outgoing = const [];
      _friendPeople = const {};
      _friendSummariesVerified = false;
    });
    if (scope == null) return;
    bool current() => mounted && read == _friendRead && scope == _currentInboxScope();
    final lists = await Future.wait([
      scope.services.social.readOwnFriendRequests(scope.actor, incoming: true),
      scope.services.social.readOwnFriendRequests(scope.actor, incoming: false),
    ]);
    if (!current()) return;
    final incoming = lists[0];
    final outgoing = lists[1];
    if (incoming == null || outgoing == null) {
      setState(() => _friendLoading = false);
      return;
    }
    final rows = [...incoming, ...outgoing];
    final ids = rows.map((row) => row.userId).toSet();
    if (ids.length != rows.length || rows.map((row) => row.requestId).toSet().length != rows.length) {
      setState(() => _friendLoading = false);
      return;
    }
    final people = <String, UserSummary>{};
    final users = ids.toList();
    var verified = true;
    for (var offset = 0; offset < users.length; offset += 30) {
      if (!current()) return;
      final end = (offset + 30).clamp(0, users.length);
      final batch = await scope.services.profiles.followInboxSummaries(users.sublist(offset, end).toSet());
      if (!current()) return;
      if (batch == null) {
        verified = false;
        break;
      }
      people.addAll(batch);
    }
    if (!current()) return;
    setState(() {
      _friendLoading = false;
      if (!verified) return;
      _verifiedFriendScope = scope;
      _incoming = incoming;
      _outgoing = outgoing;
      _friendPeople = people;
      _friendSummariesVerified = true;
    });
  }

  Future<void> _loadFollows() async {
    final scope = _currentInboxScope();
    final read = ++_followRead;
    setState(() {
      _followLoading = scope != null;
      _loadingFollowScope = scope;
      _verifiedFollowScope = null;
      _follows = const [];
      _followPeople = const {};
      _followSummariesVerified = false;
    });
    if (scope == null) return;
    final rows = await scope.services.social.readOwnFollowRequests(scope.actor);
    if (!mounted || read != _followRead || scope != _currentInboxScope()) return;
    final people = rows != null && rows.isNotEmpty
        ? await scope.services.profiles.followInboxSummaries({for (final row in rows) row.userId})
        : const <String, UserSummary>{};
    if (!mounted || read != _followRead || scope != _currentInboxScope()) return;
    setState(() {
      _followLoading = false;
      if (rows == null) return;
      _verifiedFollowScope = scope;
      _follows = rows;
      _followPeople = people ?? const {};
      _followSummariesVerified = people != null;
    });
  }

  Future<void> _actFollow(FollowRequest row, _InboxScope scope,
      Future<void> Function() action, String success) async {
    if (scope != _currentInboxScope() || scope != _verifiedFollowScope ||
        !_followSummariesVerified || !_follows.contains(row) || _busy.contains(row.followId)) {
      return;
    }
    await _act(row.followId, scope, action, success);
  }

  Future<void> _actFriend(FriendRequest row, _InboxScope scope,
      Future<void> Function() action, String success) async {
    if (scope != _currentInboxScope() || scope != _verifiedFriendScope ||
        !_friendSummariesVerified || (!_incoming.contains(row) && !_outgoing.contains(row)) ||
        _busy.contains(row.requestId)) {
      return;
    }
    await _act(row.requestId, scope, action, success);
  }

  Future<void> _act(String key, _InboxScope scope,
      Future<void> Function() action, String success) async {
    bool current() => mounted && scope == _currentInboxScope();
    if (!current()) return;
    setState(() => _busy.add(key));
    try {
      await action();
      if (!current()) return;
      await _load();
      if (mounted && current()) showMessage(context, success);
    } catch (error) {
      if (mounted && current()) showMessage(context, describeError(error), isError: true);
    } finally {
      if (current()) setState(() => _busy.remove(key));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final scope = _currentInboxScope();
    final verifiedFriends = scope != null && scope == _verifiedFriendScope && _friendSummariesVerified;
    final verifiedFollows = scope != null && scope == _verifiedFollowScope && _followSummariesVerified;
    final isEmpty = verifiedFriends && verifiedFollows &&
        _incoming.isEmpty && _outgoing.isEmpty && _follows.isEmpty;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.requestsTitle)),
      body: isEmpty
          ? EmptyStateView(title: l10n.requestsNone, message: l10n.followRequestsEmptyBody,
              icon: Icons.person_add_alt_outlined)
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(children: [
                if (!verifiedFriends || _incoming.isNotEmpty) _SectionHeader(label: l10n.requestsFriends),
                if (_friendLoading && scope == _loadingFriendScope)
                  const Center(child: CircularProgressIndicator())
                else if (!verifiedFriends)
                  _retryRow('friend-requests-retry', scope == null ? null : _loadFriends, l10n)
                else ...[
                  if (_incoming.length == 30) _recentOnly(l10n),
                  for (final request in _incoming) _friendRow(request, scope, l10n, incoming: true),
                ],
                if (!verifiedFollows || _follows.isNotEmpty) _SectionHeader(label: l10n.requestsFollows),
                if (_followLoading && scope == _loadingFollowScope)
                  const Center(child: CircularProgressIndicator())
                else if (!verifiedFollows)
                  _retryRow('follow-requests-retry', scope == null ? null : _loadFollows, l10n)
                else ...[
                  if (_follows.length == 30) _recentOnly(l10n),
                  for (final request in _follows) _followRow(request, scope, l10n),
                ],
                if (verifiedFriends && _outgoing.isNotEmpty) ...[
                  _SectionHeader(label: l10n.followRequestsSent),
                  if (_outgoing.length == 30) _recentOnly(l10n),
                  for (final request in _outgoing) _friendRow(request, scope, l10n, incoming: false),
                ],
                const SizedBox(height: Space.x24),
              ]),
            ),
    );
  }

  Widget _retryRow(String key, VoidCallback? retry, L10n l10n) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Padding(padding: const EdgeInsets.symmetric(horizontal: Space.x16),
          child: Text(l10n.stateErrorGeneric)),
      TextButton(key: Key(key), onPressed: retry, child: Text(l10n.actionRetry)),
    ],
  );

  Widget _recentOnly(L10n l10n) => Padding(
    padding: const EdgeInsets.symmetric(horizontal: Space.x16),
    child: Text(l10n.requestsRecentOnly),
  );

  Widget _friendRow(FriendRequest row, _InboxScope scope, L10n l10n, {required bool incoming}) {
    final identity = _friendPeople[row.userId];
    return _RequestRow(
      title: identity?.title ?? l10n.ownListUnavailable,
      seed: row.userId,
      handle: identity?.handle,
      note: identity != null && incoming ? row.note : null,
      canOpenProfile: identity != null,
      busy: _busy.contains(row.requestId),
      // The owner has authority to decline/cancel a masked edge, but accepting
      // an unidentified person is not an informed decision.
      primaryLabel: incoming && identity != null ? l10n.requestsAccept : null,
      onPrimary: incoming && identity != null ? () => _actFriend(
        row, scope, () => scope.services.social.acceptFriendRequest(row.requestId),
        l10n.followRequestsNowFriends,
      ) : null,
      secondaryLabel: incoming ? l10n.requestsDecline : l10n.actionCancel,
      onSecondary: () => _actFriend(
        row, scope,
        () => incoming ? scope.services.social.declineFriendRequest(row.requestId) :
            scope.services.social.cancelFriendRequest(row.requestId),
        incoming ? l10n.followRequestsDeclined : l10n.followRequestsCancelled,
      ),
    );
  }

  Widget _followRow(FollowRequest row, _InboxScope scope, L10n l10n) {
    final identity = _followPeople[row.userId];
    return _RequestRow(
      title: identity?.title ?? l10n.ownListUnavailable,
      seed: row.userId,
      handle: identity?.handle,
      canOpenProfile: identity != null,
      busy: _busy.contains(row.followId),
      // Verified pending follow decisions remain independent of profile visibility.
      primaryLabel: l10n.communityModerationApprove,
      onPrimary: () => _actFollow(
        row, scope, () => scope.services.social.approveFollowRequest(row.followId),
        l10n.communityModerationApproved,
      ),
      secondaryLabel: l10n.communityModerationDeny,
      onSecondary: () => _actFollow(
        row, scope, () => scope.services.social.denyFollowRequest(row.followId),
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
      padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x20, Space.x16, Space.x8),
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
      padding: const EdgeInsets.symmetric(horizontal: Space.x16, vertical: Space.x12),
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
                  style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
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
                      style: TextStyle(color: colors.textMuted, fontSize: 12, height: 1.3),
                    ),
                  ),
              ],
            ),
          ),
          if (busy)
            const Padding(
              padding: EdgeInsets.symmetric(horizontal: Space.x12),
              child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
            )
          else ...[
            if (primaryLabel != null)
              FilledButton(
                onPressed: onPrimary,
                style: FilledButton.styleFrom(
                  minimumSize: const Size(0, 34),
                  padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                  textStyle: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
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
