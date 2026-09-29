import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/post.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/paged_list.dart';
import 'post_card.dart';

/// The caller's archived posts, most recently archived first: `GET /posts/archived`.
///
/// An archived post is hidden from everybody else and missing from the author's own timeline, so this is the one
/// place it is listed. Each row is the ordinary post card; its menu offers Restore, and a restored (or deleted)
/// post leaves this list — the card's `onRemoved`. Reached from the own profile's menu and from Settings.
class ArchivedPostsScreen extends StatefulWidget {
  const ArchivedPostsScreen({super.key});

  @override
  State<ArchivedPostsScreen> createState() => _ArchivedPostsScreenState();
}

class _ArchivedPostsScreenState extends State<ArchivedPostsScreen> {
  final _listKey = GlobalKey<PagedListViewState<Post>>();

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final posts = NexoraScope.of(context).posts;
    return Scaffold(
      appBar: AppBar(title: Text(l10n.archivedPostsTitle)),
      body: PagedListView<Post>(
        key: _listKey,
        loader: (cursor) async {
          final page = await posts.archived(cursor: cursor as String?);
          return PageResult(page.items, nextCursor: page.nextCursor);
        },
        header: Padding(
          padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x12, Space.x16, Space.x8),
          child: Text(
            l10n.archivedPostsLead,
            style: TextStyle(color: colors.textMuted, fontSize: 13, height: 1.4),
          ),
        ),
        emptyTitle: l10n.archivedPostsEmptyTitle,
        emptyMessage: l10n.archivedPostsEmptyBody,
        emptyIcon: Icons.archive_outlined,
        itemBuilder: (context, post, index) => PostCard(
          key: ValueKey('archived-${post.id}'),
          post: post,
          onRemoved: () => _listKey.currentState?.removeWhere((item) => item.id == post.id),
        ),
      ),
    );
  }
}
