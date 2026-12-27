import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/api_exception.dart';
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
  GlobalKey<PagedListViewState<Post>> _listKey =
      GlobalKey<PagedListViewState<Post>>();
  List<BookmarkCollection> _collections = const [];
  bool _collectionsFailed = false;
  bool _collectionsKnown = false;
  bool _renaming = false;
  bool _renameUnconfirmed = false;
  String? _renameAttemptOwner;
  final Set<String> _renameReviewOwners = {};
  int _collectionsRead = 0;
  String? _collectionsOwner;
  _Filter _filter = const _All();
  late final Services _services;
  String? _scopeOwner;
  int? _scopeEpoch;
  int _listScope = 0;
  int _listRead = 0;
  ValueNotifier<bool> _listRetired = ValueNotifier(false);
  final List<ValueNotifier<bool>> _retiredSignals = [];
  StreamSubscription<void>? _credentials;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scopeOwner = _ownActor(_services);
    _scopeEpoch = _services.api.credentialEpoch;
    _services.session.addListener(_scopeChanged);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _scopeChanged(),
    );
    unawaited(_loadCollections());
  }

  @override
  void dispose() {
    _services.session.removeListener(_scopeChanged);
    _credentials?.cancel();
    _listRetired.value = true;
    _listRetired.dispose();
    for (final signal in _retiredSignals) {
      signal.dispose();
    }
    super.dispose();
  }

  String? _ownActor(Services services) {
    if (!services.api.hasSession ||
        !services.session.isValidated ||
        services.session.status != AuthStatus.signedIn) {
      return null;
    }
    return services.session.profileCacheOwner;
  }

  bool _scopeIsCurrent(Services services, String actor, int epoch) =>
      mounted &&
      identical(services, _services) &&
      _scopeOwner == actor &&
      _scopeEpoch == epoch &&
      _ownActor(services) == actor &&
      services.api.credentialEpoch == epoch;

  bool _listIsCurrent(String actor, int epoch, int generation) =>
      _scopeIsCurrent(_services, actor, epoch) && generation == _listScope;

  void _resetList() {
    _listRetired.value = true;
    _retiredSignals.add(_listRetired);
    _listRetired = ValueNotifier(false);
    _listScope++;
    _listRead++;
    _listKey = GlobalKey<PagedListViewState<Post>>();
  }

  void _scopeChanged() {
    if (!mounted) return;
    final actor = _ownActor(_services), epoch = _services.api.credentialEpoch;
    if (actor == _scopeOwner && epoch == _scopeEpoch) return;
    ScaffoldMessenger.maybeOf(context)?.hideCurrentSnackBar();
    setState(() {
      _scopeOwner = actor;
      _scopeEpoch = epoch;
      _collectionsRead++;
      final attempted = _renameAttemptOwner;
      if (attempted != null) _renameReviewOwners.add(attempted);
      _renameAttemptOwner = null;
      _collections = const [];
      _collectionsOwner = null;
      _filter = const _All();
      _collectionsFailed = false;
      _collectionsKnown = false;
      _renaming = false;
      _renameUnconfirmed = actor != null && _renameReviewOwners.contains(actor);
      _resetList();
    });
    if (actor != null) unawaited(_loadCollections());
  }

  Future<void> _loadCollections() async {
    if (_renaming || _renameUnconfirmed) return;
    final actor = _scopeOwner, epoch = _scopeEpoch;
    if (actor == null ||
        epoch == null ||
        !_scopeIsCurrent(_services, actor, epoch)) {
      return;
    }
    final sequence = ++_collectionsRead;
    List<BookmarkCollection>? collections;
    try {
      collections = await _services.bookmarks.checkCurrentCollections();
    } catch (_) {}
    if (!_scopeIsCurrent(_services, actor, epoch) ||
        sequence != _collectionsRead) {
      return;
    }
    setState(() {
      if (collections == null) {
        // An unavailable own read is not an empty catalogue.
        _collectionsFailed = true;
        return;
      }
      _collectionsOwner = actor;
      _adoptCurrentCollections(collections, refreshList: false);
    });
  }

  Future<void> _rename(BookmarkCollection collection) async {
    final from = collection.name;
    if (from == null || _renaming || _renameUnconfirmed) return;
    final services = NexoraScope.of(context);
    final actor = _ownActor(services);
    if (actor == null) return;
    if (actor != _collectionsOwner) return;
    final epoch = services.api.credentialEpoch;
    if (!_scopeIsCurrent(services, actor, epoch)) return;
    final selection = _filter;
    setState(() => _renaming = true);
    final to = await askCollectionName(context, current: from);
    if (!mounted) return;
    if (!_scopeIsCurrent(services, actor, epoch)) return;
    if (to == null ||
        services.api.credentialEpoch != epoch ||
        !identical(_filter, selection) ||
        !_collections.any((row) => !row.isDefault && row.name == from)) {
      setState(() => _renaming = false);
      return;
    }
    ++_collectionsRead;
    _renameAttemptOwner = actor;
    final verified = await services.bookmarks.renameCollection(
      from: from,
      to: to,
    );
    if (!mounted) return;
    if (!_scopeIsCurrent(services, actor, epoch)) return;
    _renameAttemptOwner = null;
    if (!verified || services.api.credentialEpoch != epoch) {
      _renameReviewOwners.add(actor);
      setState(() {
        _renaming = false;
        _renameUnconfirmed = true;
      });
      return;
    }

    _renameReviewOwners.remove(actor);
    // The positive receipt is not the total of a possibly merged destination.
    showMessage(context, L10n.of(context).savedRenamed(to));
    final current = await services.bookmarks.checkCurrentCollections();
    if (!mounted) return;
    if (!_scopeIsCurrent(services, actor, epoch)) return;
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
    bool refreshList = true,
  }) {
    _collections = current;
    _collectionsKnown = true;
    _collectionsFailed = false;
    final filter = _filter;
    if (filter is! _InCollection) return;
    for (final row in current) {
      final matches = destination == null
          ? row.isDefault == filter.collection.isDefault &&
                row.name == filter.collection.name
          : !row.isDefault && row.name == destination;
      if (matches) {
        final priorQuery = filter.query;
        _filter = _InCollection(row);
        if ((_filter as _InCollection).query != priorQuery) {
          _resetList();
        } else if (refreshList) {
          _listKey.currentState?.refresh();
        }
        return;
      }
    }
    _filter = const _All();
    _resetList();
  }

  Future<void> _checkAfterUnconfirmedRename() async {
    if (!_renameUnconfirmed || _renaming) return;
    final services = NexoraScope.of(context);
    final actor = _ownActor(services);
    if (actor == null) return;
    final epoch = services.api.credentialEpoch;
    if (!_scopeIsCurrent(services, actor, epoch)) return;
    setState(() => _renaming = true);
    final observed = await services.bookmarks.checkCurrentCollections();
    if (!mounted) return;
    if (!_scopeIsCurrent(services, actor, epoch)) return;
    setState(() {
      _renaming = false;
      if (observed == null || services.api.credentialEpoch != epoch) return;
      _adoptCurrentCollections(observed);
      // A valid current list does not determine who performed an earlier change.
      _renameReviewOwners.remove(actor);
      _collectionsOwner = actor;
      _renameUnconfirmed = false;
    });
  }

  void _select(_Filter filter) {
    final actor = _scopeOwner, epoch = _scopeEpoch;
    if (actor == null ||
        epoch == null ||
        !_scopeIsCurrent(_services, actor, epoch) ||
        _renaming) {
      return;
    }
    final prior = _filter;
    if ((prior is _All && filter is _All) ||
        (prior is _InCollection &&
            filter is _InCollection &&
            prior.query == filter.query)) {
      return;
    }
    setState(() {
      _filter = filter;
      _resetList();
    });
  }

  void _onPostChanged(Post post, String actor, int epoch, int generation) {
    if (!_listIsCurrent(actor, epoch, generation)) return;
    if (!post.viewerBookmarked) {
      _listKey.currentState?.removeWhere((item) => item.id == post.id);
    } else if (_filter is _InCollection) {
      _listKey.currentState?.refresh();
    }
    unawaited(_loadCollections());
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final actor = _scopeOwner, epoch = _scopeEpoch;
    if (actor == null ||
        epoch == null ||
        !_scopeIsCurrent(_services, actor, epoch)) {
      return Scaffold(
        appBar: AppBar(title: Text(l10n.savedScreenTitle)),
        body: EmptyStateView(
          title: l10n.deleteAccountScreenSessionChanged,
          message: l10n.emptySavedBody,
          icon: Icons.lock_outline,
        ),
      );
    }
    final filter = _filter;
    final generation = _listScope;
    final signal = _listRetired;
    bool current() => _listIsCurrent(actor, epoch, generation);
    final renamable = filter is _InCollection && !filter.collection.isDefault
        ? filter.collection
        : null;
    final query = filter is _InCollection ? filter.query : null;
    return Scaffold(
      appBar: AppBar(
        title: Text(
          filter is _InCollection
              ? collectionTitle(l10n, filter.collection)
              : l10n.savedScreenTitle,
        ),
        actions: [
          if (renamable != null)
            IconButton(
              onPressed: _renaming || _renameUnconfirmed
                  ? null
                  : () => _rename(renamable),
              icon: const Icon(Icons.drive_file_rename_outline),
              tooltip: l10n.savedRenameCollection,
            ),
        ],
      ),
      body: PagedListView<Post>(
        key: _listKey,
        header: _collectionBar(context),
        emptyContinuationLabel: l10n.ownListLoadMore,
        restartPageOnError: (error) =>
            error is ApiException &&
            error.status == 400 &&
            error.code == 'INVALID_CURSOR',
        restartPageLabel: l10n.savedReloadPosts,
        loader: (cursor) async {
          if (!current() || (cursor != null && cursor is! String)) {
            throw StateError('Saved list scope retired');
          }
          final read = cursor == null ? ++_listRead : _listRead;
          final page = await _services.bookmarks.listExact(
            collection: query,
            cursor: cursor as String?,
          );
          if (!current() || read != _listRead) {
            throw StateError('Saved list scope retired');
          }
          return PageResult(page.items, nextCursor: page.nextCursor);
        },
        emptyTitle: filter is _InCollection
            ? l10n.savedCollectionEmptyTitle
            : l10n.emptySavedTitle,
        emptyMessage: filter is _InCollection
            ? l10n.savedCollectionEmptyBody
            : l10n.emptySavedBody,
        emptyIcon: Icons.bookmark_border,
        itemBuilder: (context, post, index) {
          if (!current()) return const SizedBox.shrink();
          return PostCard(
            key: ValueKey((actor, epoch, post.id)),
            post: post,
            privateScopeCurrent: current,
            privateScopeRetired: signal,
            onChanged: () => _onPostChanged(post, actor, epoch, generation),
            onRemoved: () {
              if (current()) {
                _listKey.currentState?.removeWhere(
                  (item) => item.id == post.id,
                );
              }
            },
          );
        },
      ),
    );
  }

  Widget _collectionBar(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final filter = _filter;
    bool selected(BookmarkCollection c) =>
        filter is _InCollection &&
        filter.collection.name == c.name &&
        filter.collection.isDefault == c.isDefault;

    return Container(
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      padding: const EdgeInsetsDirectional.symmetric(
        horizontal: Space.x12,
        vertical: Space.x4,
      ),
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
                    onSelected: _renaming ? null : (_) => _select(const _All()),
                  ),
                ),
                for (final collection in _collections)
                  Padding(
                    padding: const EdgeInsetsDirectional.only(end: Space.x6),
                    child: ChoiceChip(
                      label: Text(
                        '${collectionTitle(l10n, collection)} (${collection.count})',
                      ),
                      selected: selected(collection),
                      materialTapTargetSize: MaterialTapTargetSize.padded,
                      onSelected: _renaming
                          ? null
                          : (_) => _select(_InCollection(collection)),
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
                  child: Semantics(
                    liveRegion: true,
                    child: Text(l10n.savedRenameUnconfirmed),
                  ),
                ),
                TextButton(
                  onPressed: _renaming ? null : _checkAfterUnconfirmedRename,
                  child: Text(l10n.savedCollectionsRetry),
                ),
              ],
            ),
          if (_collectionsKnown &&
              _collections.where((c) => !c.isDefault).isEmpty &&
              !_collectionsFailed)
            Padding(
              padding: const EdgeInsetsDirectional.only(
                start: Space.x4,
                bottom: Space.x4,
              ),
              child: Text(
                l10n.savedCollectionsHint,
                style: TextStyle(color: colors.textSubtle, fontSize: 12),
              ),
            ),
        ],
      ),
    );
  }
}
