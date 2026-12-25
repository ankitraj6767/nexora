import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/community.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../widgets/avatar.dart';
import '../../widgets/paged_list.dart';
import '../../widgets/states.dart';
import '../../widgets/user_picker.dart';

/// The community roster, with moderation actions for whoever holds a role.
///
/// The role ladder is **strict**: nobody outranks themselves, which is what stops two moderators evicting
/// each other, and an admin cannot act on the owner. Controls are hidden where the server would refuse
/// rather than shown and failing.
class CommunityMembersScreen extends StatefulWidget {
  const CommunityMembersScreen({super.key, required this.communityId});

  final String communityId;

  @override
  State<CommunityMembersScreen> createState() => _CommunityMembersScreenState();
}

class _CommunityMembersScreenState extends State<CommunityMembersScreen> {
  var _listKey = GlobalKey<PagedListViewState<CommunityMember>>();
  Community? _community;
  bool _inviting = false;
  late final Services _services;
  late int _scopeSession;
  String? _scopeOwner;
  StreamSubscription<void>? _credentialChanges;

  bool get _ownsScope => _scopeOwner != null &&
      _scopeOwner == _services.session.profileCacheOwner &&
      _scopeSession == _services.api.sessionGeneration;

  bool get _canInvite {
    final community = _community;
    return _ownsScope && community != null && community.id == widget.communityId &&
        const ['OWNER', 'ADMIN', 'MODERATOR', 'MEMBER'].contains(community.viewerRole) &&
        !community.viewerBanned &&
        (community.canModerate || community.memberInviteEnabled);
  }

  void _syncScope() {
    final session = _services.api.sessionGeneration;
    final owner = _services.session.profileCacheOwner;
    if (!mounted || (session == _scopeSession && owner == _scopeOwner)) return;
    _scopeSession = session;
    _scopeOwner = owner;
    setState(() {
      _community = null;
      _inviting = false;
      _listKey = GlobalKey<PagedListViewState<CommunityMember>>();
    });
    if (owner != null) _loadCommunity();
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scopeSession = _services.api.sessionGeneration;
    _scopeOwner = _services.session.profileCacheOwner;
    _services.session.addListener(_syncScope);
    _credentialChanges = _services.api.credentialEpochChanges.listen((_) => _syncScope());
    _loadCommunity();
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncScope);
    _credentialChanges?.cancel();
    super.dispose();
  }

  Future<void> _loadCommunity() async {
    if (!_ownsScope) return;
    final owner = _scopeOwner;
    final session = _scopeSession;
    try {
      final community = await _services.communities.byId(widget.communityId);
      if (mounted && _ownsScope && owner == _scopeOwner && session == _scopeSession) {
        setState(() => _community = community);
      }
    } catch (_) {
      // The roster still renders; only the action set depends on this.
    }
  }

  Future<void> _invite() async {
    if (!_canInvite || _inviting) return;
    final owner = _scopeOwner;
    final session = _scopeSession;
    final community = _community!;
    final l10n = L10n.of(context);
    bool current() => mounted && _canInvite && owner == _scopeOwner && session == _scopeSession;
    setState(() => _inviting = true);
    try {
      final person = await showUserPicker(context, title: l10n.communityMembersInvite, excludeUserId: owner);
      if (!mounted || !current() || person == null || person.kind != 'USER' || person.id == owner) return;
      final accepted = await showDialog<bool>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: Text(l10n.communityMembersInvite),
          content: Text(l10n.communityMembersInviteConfirm(person.title, community.name)),
          actions: [
            TextButton(onPressed: () => Navigator.of(dialogContext).pop(false), child: Text(l10n.actionCancel)),
            FilledButton(onPressed: () => Navigator.of(dialogContext).pop(true), child: Text(l10n.actionSend)),
          ],
        ),
      );
      if (!mounted || !current() || accepted != true) return;
      await _services.communities.invite(community.id, person.id);
      if (mounted && current()) showMessage(context, l10n.communityMembersInvitationSent);
    } catch (error) {
      if (mounted && current()) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted && _ownsScope && owner == _scopeOwner && session == _scopeSession) {
        setState(() => _inviting = false);
      }
    }
  }

  /// Whether the viewer may act on this member.
  ///
  /// Mirrors the server's ladder rather than approximating it: the owner is untouchable, an admin may act
  /// on moderators and members, a moderator may act only on members.
  bool _canActOn(CommunityMember member) {
    final community = _community;
    if (!_ownsScope || community == null) return false;
    if (member.userId == NexoraScope.of(context).session.me?.userId) return false;
    if (member.role == 'OWNER') return false;
    if (community.viewerRole == 'OWNER') return true;
    if (community.viewerRole == 'ADMIN') return member.role != 'ADMIN';
    if (community.viewerRole == 'MODERATOR') return member.role == 'MEMBER';
    return false;
  }

  Future<void> _memberMenu(CommunityMember member) async {
    if (!_ownsScope) return;
    final owner = _scopeOwner;
    final session = _scopeSession;
    bool current() => mounted && _ownsScope && owner == _scopeOwner && session == _scopeSession;
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    final community = _community;
    final canManageRoles = community?.canAdminister ?? false;

    final action = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.person_outline),
              title: Text(l10n.communityMembersViewProfile),
              onTap: () => Navigator.of(context).pop('profile'),
            ),
            if (canManageRoles && _canActOn(member)) ...[
              if (member.role != 'MODERATOR')
                ListTile(
                  leading: const Icon(Icons.shield_outlined),
                  title: Text(l10n.communityMembersMakeModerator),
                  onTap: () => Navigator.of(context).pop('MODERATOR'),
                ),
              if (member.role != 'ADMIN')
                ListTile(
                  leading: const Icon(Icons.admin_panel_settings_outlined),
                  title: Text(l10n.communityMembersMakeAdmin),
                  onTap: () => Navigator.of(context).pop('ADMIN'),
                ),
              if (member.role != 'MEMBER')
                ListTile(
                  leading: const Icon(Icons.person_outline),
                  title: Text(l10n.communityMembersMakeMember),
                  onTap: () => Navigator.of(context).pop('MEMBER'),
                ),
            ],
            if (_canActOn(member)) ...[
              ListTile(
                leading: const Icon(Icons.person_remove_outlined),
                title: Text(l10n.communityMembersRemove),
                onTap: () => Navigator.of(context).pop('remove'),
              ),
              ListTile(
                leading: const Icon(Icons.gavel_outlined),
                title: Text(l10n.communityMembersBan),
                subtitle: Text(l10n.communityMembersBanSubtitle),
                onTap: () => Navigator.of(context).pop('ban'),
              ),
            ],
          ],
        ),
      ),
    );
    if (action == null || !mounted || !current()) return;

    try {
      switch (action) {
        case 'profile':
          context.push('/u/${member.handle ?? member.userId}');
          return;
        case 'remove':
          final ok = await confirmDestructive(
            context,
            title: l10n.communityMembersRemoveTitle(member.title),
            message: l10n.communityMembersRemoveBody,
            confirmLabel: l10n.actionRemove,
            cancelLabel: l10n.actionCancel,
          );
          if (!ok || !current()) return;
          await services.communities.removeMember(widget.communityId, member.memberId);
        case 'ban':
          final ok = await confirmDestructive(
            context,
            title: l10n.communityMembersBanTitle(member.title),
            message: l10n.communityMembersBanBody,
            confirmLabel: l10n.communityMembersBan,
            cancelLabel: l10n.actionCancel,
          );
          if (!ok || !current()) return;
          await services.communities.ban(widget.communityId, member.userId);
        default:
          await services.communities.setMemberRole(widget.communityId, member.memberId, action);
      }
      if (!current()) return;
      await _listKey.currentState?.refresh();
      if (!mounted || !current()) return;
      showMessage(context, l10n.actionDone);
    } catch (error) {
      if (mounted && current()) showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final services = NexoraScope.of(context);

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.communitiesMembers),
        actions: [
          if (_canInvite)
            IconButton(
              key: const Key('community-invite-person'),
              onPressed: _inviting ? null : _invite,
              icon: const Icon(Icons.person_add_alt_1),
              tooltip: l10n.communityMembersInvite,
            ),
        ],
      ),
      body: !_ownsScope ? const LoadingState() : PagedListView<CommunityMember>(
        key: _listKey,
        loader: (cursor) async {
          final page = await services.communities.members(widget.communityId, cursor: cursor as String?);
          return PageResult(page.items, nextCursor: page.nextCursor);
        },
        emptyTitle: l10n.communityMembersEmptyTitle,
        emptyMessage: l10n.communityMembersEmptyBody,
        emptyIcon: Icons.people_outline,
        itemBuilder: (context, member, index) => ListTile(
          onTap: () => _memberMenu(member),
          leading: Avatar(label: member.title, seed: member.userId),
          title: Text(
            member.title,
            style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
          ),
          subtitle: member.handle == null
              ? null
              : Text('@${member.handle}', style: TextStyle(color: colors.textMuted, fontSize: 12)),
          trailing: member.role == 'MEMBER'
              ? null
              : Pill(
                  label: switch (member.role) {
                    'OWNER' => l10n.communityMembersRoleOwner,
                    'ADMIN' => l10n.communityMembersRoleAdmin,
                    'MODERATOR' => l10n.communityMembersRoleModerator,
                    _ => member.role,
                  },
                  color: member.role == 'OWNER' ? colors.accent : null,
                  background: member.role == 'OWNER' ? colors.accentSubtle : null,
                ),
        ),
      ),
    );
  }
}
