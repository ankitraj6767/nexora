import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/community.dart';
import '../../models/profile.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/paged_list.dart';
import '../../widgets/states.dart';
import '../communities/communities_screen.dart';

/// A profile's Communities tab: `GET /communities/joined-by/{userId}`.
///
/// ## What the list can contain is the server's decision
/// Another person's tab shows public communities, plus restricted ones the viewer is also in; private
/// communities never appear on anybody else's profile. The owner sees all of theirs, with a note saying so.
///
/// ## A withheld tab is not an empty one
/// When the owner's `privacy.profile.communities_visibility` withholds the tab the server answers
/// `403 COMMUNITIES_LIST_PRIVATE`. That renders as "private", never as the empty state — "not in any
/// communities" would be a claim about the person that is not true — and not as an error, because there is
/// nothing to retry.
class ProfileCommunitiesTab extends StatefulWidget {
  const ProfileCommunitiesTab({super.key, required this.profile});

  final Profile profile;

  @override
  State<ProfileCommunitiesTab> createState() => _ProfileCommunitiesTabState();
}

class _ProfileCommunitiesTabState extends State<ProfileCommunitiesTab> {
  bool _withheld = false;

  /// Whether [error] is the owner's setting withholding the tab rather than a failure.
  static bool isWithheld(Object error) =>
      error is ApiException && error.status == 403 && error.code == 'COMMUNITIES_LIST_PRIVATE';

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final profile = widget.profile;
    final communities = NexoraScope.of(context).communities;

    if (_withheld) {
      return ListView(
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(vertical: Space.x40),
            child: EmptyStateView(
              title: l10n.profileCommunitiesWithheldTitle,
              message: l10n.profileCommunitiesWithheldBody,
              icon: Icons.lock_outline,
            ),
          ),
        ],
      );
    }

    return PagedListView<Community>(
      key: const PageStorageKey('profile-communities'),
      loader: (cursor) async {
        try {
          final page = await communities.joinedBy(profile.userId, cursor: cursor as String?);
          return PageResult(page.items, nextCursor: page.nextCursor);
        } catch (error) {
          if (cursor == null && isWithheld(error)) {
            if (mounted) setState(() => _withheld = true);
            return const PageResult(<Community>[]);
          }
          rethrow;
        }
      },
      header: profile.isSelf
          ? Padding(
              padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x12, Space.x16, Space.x4),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      l10n.profileCommunitiesOwnNote,
                      style: TextStyle(color: colors.textSubtle, fontSize: 12, height: 1.4),
                    ),
                  ),
                  TextButton(
                    onPressed: () => context.push('/settings/privacy'),
                    style: TextButton.styleFrom(minimumSize: const Size(kTapTarget, kTapTarget)),
                    child: Text(l10n.settingsPrivacy),
                  ),
                ],
              ),
            )
          : null,
      emptyTitle: l10n.profileCommunitiesEmptyTitle,
      emptyMessage: profile.isSelf ? l10n.profileCommunitiesEmptyOwn : l10n.profileCommunitiesEmptyOther,
      emptyIcon: Icons.groups_outlined,
      itemBuilder: (context, community, index) => CommunityTile(community: community),
    );
  }
}
