import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/post.dart';
import '../../services/services.dart';
import '../../widgets/paged_list.dart';
import 'post_card.dart';

/// Saved posts.
///
/// Collections exist server-side but are not surfaced here yet: `GET /bookmarks/collections` and the
/// rename endpoint are real, and a picker for them is worth building once somebody has enough saved posts
/// to need one. Until then a single list is the honest shape rather than an empty folder tree.
class SavedScreen extends StatefulWidget {
  const SavedScreen({super.key});

  @override
  State<SavedScreen> createState() => _SavedScreenState();
}

class _SavedScreenState extends State<SavedScreen> {
  final _listKey = GlobalKey<PagedListViewState<Post>>();

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);

    return Scaffold(
      appBar: AppBar(title: Text(l10n.savedScreenTitle)),
      body: PagedListView<Post>(
        key: _listKey,
        loader: (cursor) async {
          final page = await services.bookmarks.list(cursor: cursor as String?);
          return PageResult(page.items, nextCursor: page.nextCursor);
        },
        emptyTitle: l10n.emptySavedTitle,
        emptyMessage: l10n.emptySavedBody,
        emptyIcon: Icons.bookmark_border,
        itemBuilder: (context, post, index) => PostCard(
          post: post,
          // Unsaving from the saved list should remove the row, since the list *is* the set of saved
          // posts — leaving it there with an empty bookmark icon looks like the action failed.
          onChanged: () {
            if (!post.viewerBookmarked) {
              _listKey.currentState?.removeWhere((item) => item.id == post.id);
            }
          },
          onRemoved: () => _listKey.currentState?.removeWhere((item) => item.id == post.id),
        ),
      ),
    );
  }
}
