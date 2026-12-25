import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/community.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/paged_list.dart';
import '../../widgets/states.dart';

/// Community discovery, search, and the ones you are in.
class CommunitiesScreen extends StatefulWidget {
  const CommunitiesScreen({super.key});

  @override
  State<CommunitiesScreen> createState() => _CommunitiesScreenState();
}

class _CommunitiesScreenState extends State<CommunitiesScreen> {
  final _search = TextEditingController();
  Timer? _debounce;
  String _query = '';
  int? _invites;
  bool _inviteCountFresh = false;
  int _inviteCountGeneration = 0;
  late final Services _services;
  String? _inviteOwner;
  late int _inviteSession;
  StreamSubscription<void>? _inviteCredentials;

  void _syncInviteCount() {
    final owner = _services.session.profileCacheOwner;
    final session = _services.api.sessionGeneration;
    if (!mounted || (_inviteOwner == owner && _inviteSession == session)) return;
    _inviteOwner = owner;
    _inviteSession = session;
    _inviteCountGeneration++;
    setState(() {
      _invites = null;
      _inviteCountFresh = false;
    });
    if (owner != null) _loadInviteCount();
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _inviteOwner = _services.session.profileCacheOwner;
    _inviteSession = _services.api.sessionGeneration;
    _services.session.addListener(_syncInviteCount);
    _inviteCredentials = _services.api.credentialEpochChanges.listen((_) => _syncInviteCount());
    _loadInviteCount();
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncInviteCount);
    _inviteCredentials?.cancel();
    _debounce?.cancel();
    _search.dispose();
    super.dispose();
  }

  Future<void> _loadInviteCount() async {
    final services = NexoraScope.of(context);
    final owner = services.session.profileCacheOwner;
    final session = services.api.sessionGeneration;
    if (owner == null) return;
    final generation = ++_inviteCountGeneration;
    final count = await services.communities.invitationCount();
    if (mounted && owner == services.session.profileCacheOwner &&
        session == services.api.sessionGeneration && generation == _inviteCountGeneration) {
      setState(() {
        _inviteCountFresh = count != null;
        // A dependency outage or malformed receipt cannot confirm a new
        // zero; preserve only this same owner's last exact observation.
        if (count != null) _invites = count;
      });
    }
  }

  void _onSearchChanged(String value) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 350), () {
      if (mounted) setState(() => _query = value.trim());
    });
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);

    return DefaultTabController(
      length: 2,
      child: Scaffold(
        appBar: AppBar(
          title: Text(l10n.communitiesTitle),
          actions: [
            IconButton(
              key: const Key('community-invites-open'),
              onPressed: () async {
                await context.push('/communities/invites');
                if (mounted) _loadInviteCount();
              },
              icon: (_invites ?? 0) > 0
                  ? Badge(label: Text('$_invites'), child: const Icon(Icons.mail_outline))
                  : const Icon(Icons.mail_outline),
              tooltip: _inviteCountFresh
                  ? l10n.communitiesInvitations
                  : _invites == null
                      ? l10n.communitiesInviteCountUnavailable
                      : l10n.communitiesInviteCountLastKnown(_invites!),

            ),
            IconButton(
              onPressed: () => context.push('/communities/new'),
              icon: const Icon(Icons.add),
              tooltip: l10n.communitiesCreate,
            ),
          ],
          bottom: TabBar(
            tabs: [
              Tab(text: l10n.communitiesDiscover),
              Tab(text: l10n.communitiesMine),
            ],
          ),
        ),
        body: Column(
          children: [
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: TextButton.icon(
                onPressed: () => context.push('/communities/pending'),
                icon: const Icon(Icons.pending_actions_outlined),
                label: Text(l10n.communityOwnPendingTitle),
              ),
            ),
            Expanded(
              child: _communityTabs(services, l10n),
            ),
          ],
        ),
      ),
    );
  }

  Widget _communityTabs(Services services, L10n l10n) => TabBarView(
          children: [
            Column(
              children: [
                Padding(
                  padding: const EdgeInsets.all(Space.x12),
                  child: TextField(
                    controller: _search,
                    onChanged: _onSearchChanged,
                    decoration: InputDecoration(
                      hintText: l10n.communityListSearchHint,
                      prefixIcon: const Icon(Icons.search),
                      isDense: true,
                    ),
                  ),
                ),
                Expanded(
                  child: PagedListView<Community>(
                    // Keyed on the query so changing it rebuilds the list from its first page rather than
                    // appending new results onto old ones.
                    key: ValueKey('discover-$_query'),
                    loader: (cursor) async {
                      final page = _query.isEmpty
                          ? await services.communities.discover(cursor: cursor as String?)
                          : await services.communities.search(_query, cursor: cursor as String?);
                      return PageResult(page.items, nextCursor: page.nextCursor);
                    },
                    emptyTitle:
                        _query.isEmpty ? l10n.communityListEmptyTitle : l10n.communityListNoMatchesTitle,
                    emptyMessage: _query.isEmpty
                        ? l10n.communityListEmptyBody
                        : l10n.communityListNoMatchesBody,
                    emptyIcon: Icons.groups_outlined,
                    itemBuilder: (context, community, index) => CommunityTile(community: community),
                  ),
                ),
              ],
            ),
            PagedListView<Community>(
              loader: (cursor) async {
                final page = await services.communities.mine(cursor: cursor as String?);
                return PageResult(page.items, nextCursor: page.nextCursor);
              },
              emptyTitle: l10n.communityListMineEmptyTitle,
              emptyMessage: l10n.communityListMineEmptyBody,
              emptyIcon: Icons.groups_outlined,
              emptyAction: FilledButton(
                onPressed: () => context.push('/communities/new'),
                child: Text(l10n.communitiesCreate),
              ),
              itemBuilder: (context, community, index) => CommunityTile(community: community),
            ),
          ],
        );
}

/// One community in a list.
class CommunityTile extends StatelessWidget {
  const CommunityTile({super.key, required this.community, this.trailing});

  final Community community;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    return ListTile(
      onTap: () => context.push('/c/${community.id}'),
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
                  community.memberCount, compactCount(community.memberCount)),
              _visibilityLabel(l10n, community.visibility),
              if (community.viewerRequestPending) l10n.communitiesRequestPending,
            ].join(' · '),
            style: TextStyle(color: colors.textMuted, fontSize: 12),
          ),
          if (community.description != null && community.description!.isNotEmpty)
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

  static String _visibilityLabel(L10n l10n, String visibility) => switch (visibility) {
        'PUBLIC' => l10n.communitySettingsVisibilityPublic,
        'RESTRICTED' => l10n.communitySettingsVisibilityRestricted,
        'PRIVATE' => l10n.communitySettingsVisibilityPrivate,
        _ => visibility,
      };
}
