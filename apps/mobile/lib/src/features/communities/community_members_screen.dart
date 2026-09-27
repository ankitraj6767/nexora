import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/community.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../widgets/avatar.dart';
import '../../widgets/paged_list.dart';
import '../../widgets/states.dart';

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
  final _listKey = GlobalKey<PagedListViewState<CommunityMember>>();
  Community? _community;

  @override
  void initState() {
    super.initState();
    _loadCommunity();
  }

  Future<void> _loadCommunity() async {
    try {
      final community = await NexoraScope.of(context).communities.byId(widget.communityId);
      if (mounted) setState(() => _community = community);
    } catch (_) {
      // The roster still renders; only the action set depends on this.
    }
  }

  /// Whether the viewer may act on this member.
  ///
  /// Mirrors the server's ladder rather than approximating it: the owner is untouchable, an admin may act
  /// on moderators and members, a moderator may act only on members.
  bool _canActOn(CommunityMember member) {
    final community = _community;
    if (community == null) return false;
    if (member.userId == NexoraScope.of(context).session.me?.userId) return false;
    if (member.role == 'OWNER') return false;
    if (community.viewerRole == 'OWNER') return true;
    if (community.viewerRole == 'ADMIN') return member.role != 'ADMIN';
    if (community.viewerRole == 'MODERATOR') return member.role == 'MEMBER';
    return false;
  }

  Future<void> _memberMenu(CommunityMember member) async {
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
    if (action == null || !mounted) return;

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
          if (!ok) return;
          await services.communities.removeMember(widget.communityId, member.memberId);
        case 'ban':
          final ok = await confirmDestructive(
            context,
            title: l10n.communityMembersBanTitle(member.title),
            message: l10n.communityMembersBanBody,
            confirmLabel: l10n.communityMembersBan,
            cancelLabel: l10n.actionCancel,
          );
          if (!ok) return;
          await services.communities.ban(widget.communityId, member.userId);
        default:
          await services.communities.setMemberRole(widget.communityId, member.memberId, action);
      }
      await _listKey.currentState?.refresh();
      if (!mounted) return;
      showMessage(context, l10n.actionDone);
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final services = NexoraScope.of(context);

    return Scaffold(
      appBar: AppBar(title: Text(l10n.communitiesMembers)),
      body: PagedListView<CommunityMember>(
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
