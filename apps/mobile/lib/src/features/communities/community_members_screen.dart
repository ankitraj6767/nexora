import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/community.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';
import '../../widgets/user_picker.dart';

/// Current authorized community roster. Native membership actions identify the
/// selected account UUID, never an invented membership-row identifier.
class CommunityMembersScreen extends StatefulWidget {
  const CommunityMembersScreen({super.key, required this.communityId});
  final String communityId;
  @override
  State<CommunityMembersScreen> createState() => _CommunityMembersScreenState();
}

class _CommunityMembersScreenState extends State<CommunityMembersScreen> {
  Community? _community;
  List<CommunityMember> _rows = const [];
  final _memberSearch = TextEditingController();
  String _memberQuery = '';
  final _positions = <String, String?>{}, _seen = <String>{};
  String? _next;
  Object? _error, _moreError;
  bool _loading = true,
      _more = false,
      _busy = false,
      _inviting = false,
      _retired = false,
      _review = false;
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
  bool _readable(Community c) =>
      c.id == _target && c.canRead && !c.viewerBanned;
  bool _inviteAllowed(Community c) =>
      _readable(c) &&
      !c.quarantined &&
      const {'OWNER', 'MODERATOR', 'MEMBER'}.contains(c.viewerRole) &&
      (c.canModerate || c.memberInviteEnabled) &&
      (!c.isOwner || c.ownerId == _owner);
  bool get _canInvite =>
      _current && !_review && _community != null && _inviteAllowed(_community!);
  bool _canAct(Community c, CommunityMember row) =>
      _readable(c) &&
      row.userId != _owner &&
      row.role != 'OWNER' &&
      row.handle != null &&
      ((c.isOwner && c.ownerId == _owner) ||
          (c.viewerRole == 'MODERATOR' && row.role == 'MEMBER'));
  bool _canTransfer(Community c, CommunityMember row) =>
      _canAct(c, row) &&
      c.isOwner &&
      c.ownerId == _owner &&
      !c.quarantined &&
      const {'MEMBER', 'MODERATOR'}.contains(row.role);
  bool _selected(CommunityMember row, int generation) =>
      _valid(generation) && _rows.contains(row) && !_review && !_loading;
  String _title(L10n l, CommunityMember row) =>
      row.displayName ??
      (row.handle == null ? l.communityMembersNeutral : '@${row.handle}');
  bool _identified(CommunityMember row) =>
      row.displayName != null || row.handle != null;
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
  void didUpdateWidget(CommunityMembersScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    _checkScope();
  }

  @override
  void dispose() {
    _services.session.removeListener(_checkScope);
    _credentials?.cancel();
    _memberSearch.dispose();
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
    final prior = _retirement;
    _signals.add(prior);
    _retirement = ValueNotifier(false);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) prior.value = true;
    });
    _community = null;
    _rows = const [];
    _positions.clear();
    _seen.clear();
    _next = null;
    _more = false;
    _moreError = null;
  }

  void _retire() {
    if (!mounted || _retired) return;
    setState(() {
      _retired = true;
      _retireProjection();
      _error = null;
      _loading = false;
      _review = false;
      _busy = false;
      _inviting = false;
    });
  }

  void _requireReview() {
    setState(() {
      _retireProjection();
      _review = true;
      _loading = false;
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
      final c = await _services.communities.byIdExact(_target);
      if (!_valid(generation)) return;
      if (!_readable(c)) {
        _retire();
        return;
      }
      final page = await _services.communities.membersExact(_target);
      if (!_valid(generation)) return;
      setState(() {
        _community = c;
        _rows = page.items;
        _next = page.nextCursor;
        _loading = false;
        for (final row in page.items) {
          _positions[row.userId] = null;
        }
      });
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
    if (!_valid(generation) || cursor == null || _busy || _inviting || _more) {
      return;
    }
    setState(() {
      _more = true;
      _moreError = null;
    });
    try {
      final page = await _services.communities.membersExact(
        _target,
        cursor: cursor,
      );
      if (!_valid(generation)) return;
      if ((page.nextCursor != null && _seen.contains(page.nextCursor)) ||
          page.items.any((row) => _positions.containsKey(row.userId))) {
        throw const FormatException('Unconfirmed roster continuation');
      }
      setState(() {
        _seen.add(cursor);
        for (final row in page.items) {
          _positions[row.userId] = cursor;
        }
        _rows = List.unmodifiable([..._rows, ...page.items]);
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

  Widget _scopedDialog(
    ValueNotifier<bool> signal,
    bool Function() current,
    Widget child,
  ) => ValueListenableBuilder<bool>(
    valueListenable: signal,
    builder: (context, retired, _) => retired || !current()
        ? AlertDialog(
            title: Text(L10n.of(context).communitySettingsUnavailableTitle),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(context).pop(false),
                child: Text(L10n.of(context).actionCancel),
              ),
            ],
          )
        : child,
  );

  Future<void> _invite() async {
    if (!_canInvite || _inviting || _busy || _more) return;
    final generation = _generation,
        c = _community!,
        owner = _owner!,
        l = L10n.of(context),
        signal = _retirement;
    bool current() => _valid(generation) && _canInvite;
    setState(() => _inviting = true);
    var dispatched = false;
    try {
      final person = await showUserPicker(
        context,
        title: l.communityMembersInvite,
        excludeUserId: owner,
        scopeCurrent: current,
        scopeRetired: signal,
      );
      if (!mounted ||
          !current() ||
          person == null ||
          person.kind != 'USER' ||
          person.id == owner) {
        return;
      }
      final accepted = await showDialog<bool>(
        context: context,
        builder: (context) => _scopedDialog(
          signal,
          current,
          AlertDialog(
            title: Text(l.communityMembersInvite),
            content: Text(
              l.communityMembersInviteConfirm(person.title, c.name),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(context).pop(false),
                child: Text(l.actionCancel),
              ),
              FilledButton(
                onPressed: () => Navigator.of(context).pop(true),
                child: Text(l.actionSend),
              ),
            ],
          ),
        ),
      );
      if (accepted != true || !current()) return;
      final fresh = await _services.communities.byIdExact(_target);
      if (!current()) return;
      if (!_inviteAllowed(fresh) || fresh.name != c.name) {
        _requireReview();
        return;
      }
      dispatched = true;
      await _services.communities.invite(_target, person.id);
      if (mounted && current()) {
        showMessage(context, l.communityMembersInvitationSent);
      }
    } catch (e) {
      if (!mounted || !current()) return;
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
      if (_current) setState(() => _inviting = false);
    }
  }

  Future<bool?> _confirm(
    CommunityMember row,
    int generation,
    String title,
    String body,
    String label,
  ) {
    final l = L10n.of(context), signal = _retirement;
    return showDialog<bool>(
      context: context,
      builder: (context) => _scopedDialog(
        signal,
        () => _selected(row, generation),
        AlertDialog(
          title: Text(title),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(body),
              if (row.handle != null) ...[
                const SizedBox(height: Space.x8),
                Text('@${row.handle}'),
              ],
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(false),
              child: Text(l.actionCancel),
            ),
            FilledButton(
              onPressed: () => Navigator.of(context).pop(true),
              child: Text(label),
            ),
          ],
        ),
      ),
    );
  }

  Future<bool?> _confirmTransfer(CommunityMember row, int generation) async {
    if (!_selected(row, generation) || row.handle == null) return false;
    final l = L10n.of(context), signal = _retirement;
    final expected = '@${row.handle}', controller = TextEditingController();
    final navigator = Navigator.of(context, rootNavigator: true);
    final route = DialogRoute<bool>(
      context: context,
      themes: InheritedTheme.capture(from: context, to: navigator.context),
      builder: (context) => ValueListenableBuilder<bool>(
        valueListenable: signal,
        builder: (context, retired, _) => retired || !_selected(row, generation)
            ? AlertDialog(
                title: Text(l.communitySettingsUnavailableTitle),
                actions: [
                  TextButton(
                    onPressed: () => Navigator.of(context).pop(false),
                    child: Text(l.actionCancel),
                  ),
                ],
              )
            : StatefulBuilder(
                builder: (context, setDialog) => AlertDialog(
                  scrollable: true,
                  title: Text(l.communityMembersTransferOwner),
                  content: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        l.communityMembersTransferBody(
                          _title(l, row),
                          expected,
                        ),
                      ),
                      const SizedBox(height: Space.x12),
                      TextField(
                        key: const Key('community-transfer-handle'),
                        controller: controller,
                        maxLength: 100,
                        autocorrect: false,
                        enableSuggestions: false,
                        decoration: InputDecoration(
                          labelText: l.communityMembersTransferType(expected),
                        ),
                        onChanged: (_) => setDialog(() {}),
                      ),
                    ],
                  ),
                  actions: [
                    TextButton(
                      onPressed: () => Navigator.of(context).pop(false),
                      child: Text(l.actionCancel),
                    ),
                    FilledButton(
                      key: const Key('community-transfer-confirm'),
                      onPressed:
                          controller.text == expected &&
                              _selected(row, generation)
                          ? () => Navigator.of(context).pop(true)
                          : null,
                      child: Text(l.communityMembersTransferOwner),
                    ),
                  ],
                ),
              ),
      ),
    );
    try {
      final result = await navigator.push(route);
      await route.completed;
      return result;
    } finally {
      controller.dispose();
    }
  }

  Future<void> _memberMenu(CommunityMember row, int generation) async {
    final community = _community;
    if (community == null ||
        !_identified(row) ||
        !_selected(row, generation) ||
        _busy ||
        _inviting ||
        _more) {
      return;
    }
    final l = L10n.of(context), signal = _retirement;
    final canAct = _canAct(community, row),
        canRoles = canAct && community.isOwner;
    final action = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => ValueListenableBuilder<bool>(
        valueListenable: signal,
        builder: (context, retired, _) => retired || !_selected(row, generation)
            ? SafeArea(
                child: Padding(
                  padding: const EdgeInsets.all(Space.x16),
                  child: Text(l.communitySettingsUnavailableTitle),
                ),
              )
            : SafeArea(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    ListTile(
                      leading: const Icon(Icons.person_outline),
                      title: Text(l.communityMembersViewProfile),
                      onTap: () => Navigator.of(context).pop('profile'),
                    ),
                    if (canRoles && row.role == 'MEMBER')
                      ListTile(
                        leading: const Icon(Icons.shield_outlined),
                        title: Text(l.communityMembersMakeModerator),
                        onTap: () => Navigator.of(context).pop('MODERATOR'),
                      ),
                    if (canRoles && row.role == 'MODERATOR')
                      ListTile(
                        leading: const Icon(Icons.person_outline),
                        title: Text(l.communityMembersMakeMember),
                        onTap: () => Navigator.of(context).pop('MEMBER'),
                      ),
                    if (_canTransfer(community, row))
                      ListTile(
                        key: const Key('community-transfer-ownership'),
                        leading: const Icon(Icons.swap_horiz_outlined),
                        title: Text(l.communityMembersTransferOwner),
                        onTap: () => Navigator.of(context).pop('transfer'),
                      ),
                    if (canAct) ...[
                      ListTile(
                        leading: const Icon(Icons.person_remove_outlined),
                        title: Text(l.communityMembersRemove),
                        onTap: () => Navigator.of(context).pop('remove'),
                      ),
                      ListTile(
                        leading: const Icon(Icons.gavel_outlined),
                        title: Text(l.communityMembersBan),
                        subtitle: Text(l.communityMembersBanSubtitle),
                        onTap: () => Navigator.of(context).pop('ban'),
                      ),
                    ],
                  ],
                ),
              ),
      ),
    );
    if (action == null || !mounted || !_selected(row, generation)) return;
    if (action == 'profile') {
      context.push('/u/${Uri.encodeComponent(row.handle ?? row.userId)}');
      return;
    }
    if (!canAct) return;
    final bool? confirmed;
    if (action == 'transfer') {
      if (!_canTransfer(community, row)) return;
      confirmed = await _confirmTransfer(row, generation);
    } else if (action == 'remove') {
      confirmed = await _confirm(
        row,
        generation,
        l.communityMembersRemoveTitle(_title(l, row)),
        l.communityMembersRemoveBody,
        l.actionRemove,
      );
    } else if (action == 'ban') {
      confirmed = await _confirm(
        row,
        generation,
        l.communityMembersBanTitle(_title(l, row)),
        l.communityMembersBanBody,
        l.communityMembersBan,
      );
    } else {
      final label = action == 'MODERATOR'
          ? l.communityMembersMakeModerator
          : l.communityMembersMakeMember;
      confirmed = await _confirm(
        row,
        generation,
        label,
        l.communityMembersRoleChangeConfirm(_title(l, row)),
        l.actionConfirm,
      );
    }
    if (confirmed != true ||
        !_selected(row, generation) ||
        _busy ||
        _inviting ||
        _more) {
      return;
    }
    await _act(row, generation, action);
  }

  Future<void> _act(CommunityMember row, int generation, String action) async {
    if (!_selected(row, generation) || _busy) return;
    final l = L10n.of(context), position = _positions[row.userId];
    setState(() => _busy = true);
    var dispatched = false;
    try {
      final fresh = await _services.communities.byIdExact(_target);
      if (!_selected(row, generation)) return;
      if (!_readable(fresh)) {
        _retire();
        return;
      }
      if (!_canAct(fresh, row) ||
          ((action == 'MODERATOR' || action == 'MEMBER') && !fresh.isOwner) ||
          (action == 'transfer' && !_canTransfer(fresh, row))) {
        _requireReview();
        return;
      }
      final page = await _services.communities.membersExact(
        _target,
        cursor: position,
      );
      if (!_selected(row, generation)) return;
      final selected = page.items
          .where(
            (r) =>
                r.userId == row.userId &&
                r.role == row.role &&
                r.joinedAt == row.joinedAt &&
                r.handle == row.handle &&
                r.displayName == row.displayName,
          )
          .toList();
      if (selected.length != 1) {
        _requireReview();
        return;
      }
      dispatched = true;
      switch (action) {
        case 'transfer':
          await _services.communities.transferOwnershipExact(
            fresh,
            _owner!,
            selected.single,
          );
        case 'remove':
          await _services.communities.removeMemberExact(_target, row.userId);
        case 'ban':
          await _services.communities.banMemberExact(_target, row.userId);
        case 'MEMBER':
        case 'MODERATOR':
          await _services.communities.setMemberRoleExact(
            _target,
            row.userId,
            action,
          );
        default:
          throw const FormatException('Invalid member action');
      }
      if (!mounted || !_selected(row, generation)) return;
      showMessage(
        context,
        action == 'transfer'
            ? l.communityMembersTransferConfirmed
            : l.actionDone,
      );
      await _load();
    } catch (e) {
      if (!mounted || !_selected(row, generation)) return;
      if (_denied(e)) {
        _retire();
        return;
      }
      if (dispatched) {
        if (action == 'transfer' &&
            e is ApiException &&
            e.fieldCode('newOwnerId') == 'OWNER_NOT_ELIGIBLE') {
          showMessage(
            context,
            l.communityMembersTransferNotEligible,
            isError: true,
          );
        }
        _requireReview();
      } else {
        showMessage(context, describeError(e), isError: true);
      }
    } finally {
      if (_current) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L10n.of(context),
        colors = context.colors,
        generation = _generation;
    final query = _memberQuery.trim().toLowerCase();
    final visible = query.isEmpty
        ? _rows
        : _rows
              .where(
                (row) =>
                    (row.displayName?.toLowerCase().contains(query) ?? false) ||
                    (row.handle != null &&
                        '@${row.handle}'.toLowerCase().contains(query)),
              )
              .toList();
    return Scaffold(
      appBar: AppBar(
        title: Text(l.communitiesMembers),
        actions: [
          if (_canInvite)
            IconButton(
              key: const Key('community-invite-person'),
              onPressed: _inviting || _busy || _more ? null : _invite,
              icon: const Icon(Icons.person_add_alt_1),
              tooltip: l.communityMembersInvite,
            ),
          if (!_retired && !_loading && !_review)
            IconButton(
              onPressed: _busy || _inviting || _more ? null : _load,
              icon: const Icon(Icons.refresh),
              tooltip: l.actionRetry,
            ),
        ],
      ),
      body: _retired
          ? EmptyStateView(
              title: l.communitySettingsUnavailableTitle,
              message: l.communitySettingsUnavailableBody,
            )
          : _review
          ? EmptyStateView(
              title: l.communitySettingsReviewTitle,
              message: l.communitySettingsReviewBody,
              action: OutlinedButton(
                onPressed: _busy || _inviting ? null : _load,
                child: Text(l.actionRetry),
              ),
            )
          : _loading
          ? const LoadingState()
          : _error != null
          ? ErrorStateView(error: _error!, onRetry: _load)
          : _rows.isEmpty && _next == null && query.isEmpty
          ? EmptyStateView(
              title: l.communityMembersEmptyTitle,
              message: l.communityMembersEmptyBody,
              icon: Icons.people_outline,
            )
          : ListView(
              children: [
                Padding(
                  padding: const EdgeInsets.all(Space.x12),
                  child: TextField(
                    key: const Key('community-member-search'),
                    controller: _memberSearch,
                    onChanged: (value) => setState(() => _memberQuery = value),
                    decoration: InputDecoration(
                      labelText: l.communityMembersSearchLoaded,
                      prefixIcon: const Icon(Icons.search),
                      suffixIcon: _memberQuery.isEmpty
                          ? null
                          : IconButton(
                              tooltip: l.messagesSearchClear,
                              onPressed: () {
                                _memberSearch.clear();
                                setState(() => _memberQuery = '');
                              },
                              icon: const Icon(Icons.close),
                            ),
                    ),
                  ),
                ),
                if (query.isNotEmpty && visible.isEmpty)
                  Padding(
                    padding: const EdgeInsets.all(Space.x16),
                    child: Text(l.communityMembersNoLoadedMatches),
                  ),
                for (final row in visible)
                  ListTile(
                    onTap: _busy || _inviting || _more || !_identified(row)
                        ? null
                        : () => _memberMenu(row, generation),
                    leading: Avatar(label: _title(l, row), seed: row.userId),
                    title: Text(
                      _title(l, row),
                      style: const TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    subtitle: row.handle == null
                        ? null
                        : Text(
                            '@${row.handle}',
                            style: TextStyle(
                              color: colors.textMuted,
                              fontSize: 12,
                            ),
                          ),
                    trailing: row.role == 'MEMBER'
                        ? null
                        : Pill(
                            label: row.role == 'OWNER'
                                ? l.communityMembersRoleOwner
                                : l.communityMembersRoleModerator,
                            color: row.role == 'OWNER' ? colors.accent : null,
                            background: row.role == 'OWNER'
                                ? colors.accentSubtle
                                : null,
                          ),
                  ),
                if (_next != null)
                  Padding(
                    padding: const EdgeInsets.all(Space.x16),
                    child: OutlinedButton(
                      onPressed: _busy || _inviting || _more ? null : _loadMore,
                      child: Text(
                        _moreError == null
                            ? l.communityMembersLoadMore
                            : l.stateLoadMoreFailed,
                      ),
                    ),
                  ),
                if (_more) const LoadingState(),
              ],
            ),
    );
  }
}
