import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/bookmark.dart';
import '../../models/post.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/paged_list.dart';
import '../../widgets/states.dart';
import 'bookmark_collections.dart';
import 'post_card.dart';

/// Saved posts, filterable by collection.
///
/// Collections are labels on bookmarks, not folders: `GET /bookmarks/collections` lists the ones in use with
/// a count each, a new one comes into existence when a post is saved into it (a post's menu → Save to
/// collection), and a move is a re-save under another name. Renaming is `POST /bookmarks/collections/rename`.
/// There is no delete: a collection disappears when its last post moves out or is unsaved.
class SavedScreen extends StatefulWidget {
  const SavedScreen({super.key});

  @override
  State<SavedScreen> createState() => _SavedScreenState();
}

/// Which slice of the saved list is showing.
sealed class _Filter {
  const _Filter();
}

class _All extends _Filter {
  const _All();
}

class _InCollection extends _Filter {
  const _InCollection(this.collection);
  final BookmarkCollection collection;

  /// The query value: empty for the default collection, which is how the server tells it from "all".
  String get query => collection.isDefault ? '' : collection.name ?? '';
}

class _SavedScreenState extends State<SavedScreen> {
  final _listKey = GlobalKey<PagedListViewState<Post>>();
  List<BookmarkCollection> _collections = const [];
  bool _collectionsFailed = false;
  bool _renaming = false;
  bool _renameUnconfirmed = false;
  int _collectionsRead = 0;
  String? _collectionsOwner;
  _Filter _filter = const _All();

  @override
  void initState() {
    super.initState();
    _loadCollections();
  }

  Future<void> _loadCollections() async {
    if (_renaming || _renameUnconfirmed) return;
    final sequence = ++_collectionsRead;
    final services = NexoraScope.of(context);
    final actor = _ownActor(services);
    if (actor == null) return;
    final epoch = services.api.credentialEpoch;
    try {
      final collections = await services.bookmarks.collections();
      if (!mounted || sequence != _collectionsRead) return;
      if (!_scopeIsCurrent(services, actor)) {
        setState(_clearOldCollections);
        return;
      }
      if (services.api.credentialEpoch != epoch) return;
      setState(() {
        _collections = collections;
        _collectionsOwner = actor;
        _collectionsFailed = false;
        // A collection that emptied out is gone; fall back to everything rather than an empty filter.
        final filter = _filter;
        if (filter is _InCollection &&
            !collections.any(
              (c) =>
                  c.name == filter.collection.name &&
                  c.isDefault == filter.collection.isDefault,
            )) {
          _filter = const _All();
          _listKey.currentState?.refresh();
        }
      });
    } catch (_) {
      if (mounted && sequence == _collectionsRead) {
        setState(() => _collectionsFailed = true);
      }
    }
  }

  String? _ownActor(Services services) {
    if (!services.api.hasSession ||
        !services.session.isValidated ||
        services.session.status != AuthStatus.signedIn) {
      return null;
    }
    return services.session.me?.userId;
  }

  bool _scopeIsCurrent(Services services, String actor) =>
      identical(services, NexoraScope.of(context)) &&
      _ownActor(services) == actor;

  void _clearOldCollections() {
    _collections = const [];
    _collectionsOwner = null;
    _filter = const _All();
    _collectionsFailed = false;
    _renameUnconfirmed = false;
    _renaming = false;
    _listKey.currentState?.refresh();
  }

  Future<void> _rename(BookmarkCollection collection) async {
    final from = collection.name;
    if (from == null || _renaming || _renameUnconfirmed) return;
    final services = NexoraScope.of(context);
    final actor = _ownActor(services);
    if (actor == null) return;
    if (actor != _collectionsOwner) {
      setState(_clearOldCollections);
      return;
    }
    final epoch = services.api.credentialEpoch;
    final selection = _filter;
    setState(() => _renaming = true);
    final to = await askCollectionName(context, current: from);
    if (!mounted) return;
    if (!_scopeIsCurrent(services, actor)) {
      setState(_clearOldCollections);
      return;
    }
    if (to == null ||
        services.api.credentialEpoch != epoch ||
        !identical(_filter, selection) ||
        !_collections.any((row) => !row.isDefault && row.name == from)) {
      setState(() => _renaming = false);
      return;
    }
    ++_collectionsRead;
    final verified = await services.bookmarks.renameCollection(
      from: from,
      to: to,
    );
    if (!mounted) return;
    if (!_scopeIsCurrent(services, actor)) {
      setState(_clearOldCollections);
      return;
    }
    if (!verified || services.api.credentialEpoch != epoch) {
      setState(() {
        _renaming = false;
        _renameUnconfirmed = true;
      });
      return;
    }

    // The positive receipt is not the total of a possibly merged destination.
    showMessage(context, L10n.of(context).savedRenamed(to));
    final current = await services.bookmarks.checkCurrentCollections();
    if (!mounted) return;
    if (!_scopeIsCurrent(services, actor)) {
      setState(_clearOldCollections);
      return;
    }
    setState(() {
      _renaming = false;
      if (current == null || services.api.credentialEpoch != epoch) {
        _collectionsFailed = true;
      } else {
        _adoptCurrentCollections(
          current,
          destination: identical(_filter, selection) ? to : null,
        );
      }
    });
  }

  void _adoptCurrentCollections(
    List<BookmarkCollection> current, {
    String? destination,
  }) {
    _collections = current;
    _collectionsFailed = false;
    final filter = _filter;
    if (filter is! _InCollection) return;
    for (final row in current) {
      final matches = destination == null
          ? row.isDefault == filter.collection.isDefault &&
                row.name == filter.collection.name
          : !row.isDefault && row.name == destination;
      if (matches) {
        _filter = _InCollection(row);
        _listKey.currentState?.refresh();
        return;
      }
    }
    _filter = const _All();
    _listKey.currentState?.refresh();
  }

  Future<void> _checkAfterUnconfirmedRename() async {
    if (!_renameUnconfirmed || _renaming) return;
    final services = NexoraScope.of(context);
    final actor = _ownActor(services);
    if (actor == null) return;
    final epoch = services.api.credentialEpoch;
    setState(() => _renaming = true);
    final observed = await services.bookmarks.checkCurrentCollections();
    if (!mounted) return;
    if (!_scopeIsCurrent(services, actor)) {
      setState(_clearOldCollections);
      return;
    }
    setState(() {
      _renaming = false;
      if (observed == null || services.api.credentialEpoch != epoch) return;
      _adoptCurrentCollections(observed);
      // A valid current list does not determine who performed an earlier change.
      _renameUnconfirmed = false;
    });
  }

  void _select(_Filter filter) {
    setState(() => _filter = filter);
    // The loader reads the filter when it runs, so a refresh is a fresh first page for the new slice.
    _listKey.currentState?.refresh();
  }

  /// A change on a card: unsaved, or filed elsewhere. Either can change the counts and this list.
  void _onPostChanged(Post post) {
    if (!post.viewerBookmarked) {
      _listKey.currentState?.removeWhere((item) => item.id == post.id);
    } else if (_filter is _InCollection) {
      // It may have moved out of the collection being shown.
      _listKey.currentState?.refresh();
    }
    _loadCollections();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    final filter = _filter;
    final renamable = filter is _InCollection && !filter.collection.isDefault ? filter.collection : null;

    return Scaffold(
      appBar: AppBar(
        title: Text(filter is _InCollection ? collectionTitle(l10n, filter.collection) : l10n.savedScreenTitle),
        actions: [
          if (renamable != null)
            IconButton(
              onPressed: _renaming || _renameUnconfirmed ? null : () => _rename(renamable),
              icon: const Icon(Icons.drive_file_rename_outline),
              tooltip: l10n.savedRenameCollection,
            ),
        ],
      ),
      body: PagedListView<Post>(
        key: _listKey,
        header: _collectionBar(context),
        loader: (cursor) async {
          final current = _filter;
          final page = await services.bookmarks.list(
            collection: current is _InCollection ? current.query : null,
            cursor: cursor as String?,
          );
          return PageResult(page.items, nextCursor: page.nextCursor);
        },
        emptyTitle: filter is _InCollection ? l10n.savedCollectionEmptyTitle : l10n.emptySavedTitle,
        emptyMessage: filter is _InCollection ? l10n.savedCollectionEmptyBody : l10n.emptySavedBody,
        emptyIcon: Icons.bookmark_border,
        itemBuilder: (context, post, index) => PostCard(
          post: post,
          // Unsaving from the saved list should remove the row, since the list *is* the set of saved
          // posts — leaving it there with an empty bookmark icon looks like the action failed.
          onChanged: () => _onPostChanged(post),
          onRemoved: () => _listKey.currentState?.removeWhere((item) => item.id == post.id),
        ),
      ),
    );
  }

  Widget _collectionBar(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final filter = _filter;
    bool selected(BookmarkCollection c) =>
        filter is _InCollection && filter.collection.name == c.name && filter.collection.isDefault == c.isDefault;

    return Container(
      decoration: BoxDecoration(border: Border(bottom: BorderSide(color: colors.border))),
      padding: const EdgeInsetsDirectional.symmetric(horizontal: Space.x12, vertical: Space.x4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                Padding(
                  padding: const EdgeInsetsDirectional.only(end: Space.x6),
                  child: ChoiceChip(
                    key: const Key('collection-all'),
                    label: Text(l10n.savedAllCollections),
                    selected: filter is _All,
                    materialTapTargetSize: MaterialTapTargetSize.padded,
                    onSelected: (_) => _select(const _All()),
                  ),
                ),
                for (final collection in _collections)
                  Padding(
                    padding: const EdgeInsetsDirectional.only(end: Space.x6),
                    child: ChoiceChip(
                      label: Text('${collectionTitle(l10n, collection)} (${collection.count})'),
                      selected: selected(collection),
                      materialTapTargetSize: MaterialTapTargetSize.padded,
                      onSelected: (_) => _select(_InCollection(collection)),
                    ),
                  ),
                if (_collectionsFailed)
                  IconButton(
                    onPressed: _loadCollections,
                    icon: const Icon(Icons.refresh),
                    tooltip: l10n.savedCollectionsRetry,
                  ),
              ],
            ),
          ),
          if (_renameUnconfirmed)
            Row(
              children: [
                Expanded(
                  child: Semantics(liveRegion: true, child: Text(l10n.savedRenameUnconfirmed)),
                ),
                TextButton(
                  onPressed: _renaming ? null : _checkAfterUnconfirmedRename,
                  child: Text(l10n.savedCollectionsRetry),
                ),
              ],
            ),
          if (_collections.where((c) => !c.isDefault).isEmpty && !_collectionsFailed)
            Padding(
              padding: const EdgeInsetsDirectional.only(start: Space.x4, bottom: Space.x4),
              child: Text(l10n.savedCollectionsHint, style: TextStyle(color: colors.textSubtle, fontSize: 12)),
            ),
        ],
      ),
    );
  }
}
