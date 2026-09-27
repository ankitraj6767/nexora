import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/page_profile.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/paged_list.dart';
import '../../widgets/states.dart';

/// Pages: discover, the ones you manage, the ones you follow.
class PagesScreen extends StatelessWidget {
  const PagesScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);

    return DefaultTabController(
      length: 3,
      child: Scaffold(
        appBar: AppBar(
          title: Text(l10n.pagesTitle),
          actions: [
            IconButton(
              onPressed: () => context.push('/pages/new'),
              icon: const Icon(Icons.add),
              tooltip: l10n.pagesCreate,
            ),
          ],
          bottom: TabBar(
            tabs: [
              Tab(text: l10n.communitiesDiscover),
              Tab(text: l10n.eventListTabYours),
              Tab(text: l10n.feedFollowing),
            ],
          ),
        ),
        body: TabBarView(
          children: [
            PagedListView<PageProfile>(
              loader: (cursor) async {
                final page = await services.pages.discover(cursor: cursor as String?);
                return PageResult(page.items, nextCursor: page.nextCursor);
              },
              emptyTitle: l10n.pageListEmptyTitle,
              emptyMessage: l10n.pageListEmptyBody,
              emptyIcon: Icons.flag_outlined,
              itemBuilder: (context, page, index) => PageTile(page: page),
            ),
            PagedListView<PageProfile>(
              loader: (cursor) async {
                final page = await services.pages.mine(cursor: cursor as String?);
                return PageResult(page.items, nextCursor: page.nextCursor);
              },
              emptyTitle: l10n.pageListMineEmptyTitle,
              emptyMessage: l10n.pageListMineEmptyBody,
              emptyIcon: Icons.flag_outlined,
              emptyAction: FilledButton(
                onPressed: () => context.push('/pages/new'),
                child: Text(l10n.pagesCreate),
              ),
              itemBuilder: (context, page, index) => PageTile(page: page),
            ),
            PagedListView<PageProfile>(
              loader: (cursor) async {
                final page = await services.pages.following(cursor: cursor as String?);
                return PageResult(page.items, nextCursor: page.nextCursor);
              },
              emptyTitle: l10n.pageListFollowingEmptyTitle,
              emptyMessage: l10n.pageListFollowingEmptyBody,
              emptyIcon: Icons.flag_outlined,
              itemBuilder: (context, page, index) => PageTile(page: page),
            ),
          ],
        ),
      ),
    );
  }
}

/// One page in a list.
class PageTile extends StatelessWidget {
  const PageTile({super.key, required this.page});

  final PageProfile page;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    return ListTile(
      onTap: () => context.push('/pages/${page.id}'),
      leading: Container(
        width: 44,
        height: 44,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: colors.surfaceSunken,
          borderRadius: BorderRadius.circular(Radii.md),
        ),
        child: Icon(Icons.flag_outlined, size: 20, color: colors.textMuted),
      ),
      title: Row(
        children: [
          Flexible(
            child: Text(
              page.name,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
            ),
          ),
          if (page.verified) ...[
            const SizedBox(width: Space.x4),
            Icon(Icons.verified, size: 13, color: colors.accent),
          ],
          if (page.isDraft) ...[
            const SizedBox(width: Space.x6),
            Pill(
              label: l10n.pagesDraft,
              color: colors.warning,
              background: colors.warningSubtle,
            ),
          ],
        ],
      ),
      subtitle: Text(
        [
          l10n.pageDetailFollowerCount(page.followerCount, compactCount(page.followerCount)),
          if (page.category != null) page.category!,
          if (page.viewerRole != null) _roleLabel(l10n, page.viewerRole!),
        ].join(' · '),
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(color: colors.textMuted, fontSize: 12),
      ),
    );
  }

  static String _roleLabel(L10n l10n, String role) => switch (role) {
        'OWNER' => l10n.communityDetailYouOwn,
        'EDITOR' => l10n.pageRoleEditor,
        'ANALYST' => l10n.pageRoleAnalyst,
        _ => role,
      };
}
