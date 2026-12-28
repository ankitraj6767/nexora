import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/profile.dart';
import '../../models/short_video.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../util/l10n_format.dart';
import '../../widgets/states.dart';

/// A profile's Reels tab: the creator's short videos as a grid — `GET /shortvideos/users/{userId}`, newest
/// first, paged by the server's cursor.
///
/// Each tile is the cover (or the video's poster frame) with its view count, and opens the reel's companion
/// post, where it plays with its comments. What the grid contains is the server's decision: every reel passes
/// the same gate as its companion post, so an archived or audience-restricted reel never reaches a viewer who
/// may not see it — which is why an empty grid on somebody else's profile is worded as "none you can see".
class ProfileReelsTab extends StatefulWidget {
  const ProfileReelsTab({super.key, required this.profile});

  final Profile profile;

  @override
  State<ProfileReelsTab> createState() => _ProfileReelsTabState();
}

class _ProfileReelsTabState extends State<ProfileReelsTab>
    with AutomaticKeepAliveClientMixin {
  final List<ShortVideo> _items = [];
  String? _cursor;
  bool _loading = true, _loadingMore = false, _restartRequired = false;
  Object? _error, _moreError;
  late final Services _services;
  StreamSubscription<void>? _changes;
  ({String owner, String target, int session, int epoch})? _scope;
  int _generation = 0;
  final Set<String> _usedCursors = {};

  @override
  bool get wantKeepAlive => true;

  ({String owner, String target, int session, int epoch})? _readScope() {
    final owner = _services.session.profileCacheOwner;
    if (owner == null || !_services.api.hasSession) return null;
    return (
      owner: owner,
      target: widget.profile.userId,
      session: _services.api.sessionGeneration,
      epoch: _services.api.credentialEpoch,
    );
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scope = _readScope();
    _services.session.addListener(_syncScope);
    _changes = _services.api.credentialEpochChanges.listen((_) => _syncScope());
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _loadFirst();
    });
  }

  @override
  void didUpdateWidget(covariant ProfileReelsTab oldWidget) {
    super.didUpdateWidget(oldWidget);
    _syncScope();
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncScope);
    _changes?.cancel();
    super.dispose();
  }

  void _syncScope() {
    if (!mounted) return;
    final scope = _readScope();
    if (scope == _scope) return;
    setState(() {
      _scope = scope;
      _generation++;
      _items.clear();
      _cursor = null;
      _usedCursors.clear();
      _error = null;
      _moreError = null;
      _loading = scope != null;
      _loadingMore = false;
      _restartRequired = false;
    });
    if (scope != null) _loadFirst();
  }

  bool _current(
    ({String owner, String target, int session, int epoch})? scope,
    int generation,
  ) =>
      mounted &&
      scope != null &&
      scope == _scope &&
      scope == _readScope() &&
      generation == _generation;

  Future<void> _loadFirst() async {
    final scope = _scope;
    if (scope == null || scope != _readScope()) return;
    final generation = ++_generation;
    setState(() {
      _loading = true;
      _error = null;
      _moreError = null;
      _loadingMore = false;
      _items.clear();
      _cursor = null;
      _usedCursors.clear();
    });
    try {
      final page = await _services.stories.reelsByAuthor(
        scope.target,
        limit: 18,
      );
      if (!_current(scope, generation)) return;
      setState(() {
        _items.addAll(page.items);
        _cursor = page.nextCursor;
        _loading = false;
        _restartRequired = false;
      });
    } catch (error) {
      if (!_current(scope, generation)) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _loadMore() async {
    final scope = _scope, cursor = _cursor;
    final generation = _generation;
    if (scope == null ||
        !_current(scope, generation) ||
        cursor == null ||
        _loadingMore ||
        _restartRequired) {
      return;
    }
    setState(() {
      _loadingMore = true;
      _moreError = null;
    });
    try {
      final page = await _services.stories.reelsByAuthor(
        scope.target,
        cursor: cursor,
        limit: 18,
      );
      if (!_current(scope, generation)) return;
      if (page.nextCursor != null && _usedCursors.contains(page.nextCursor)) {
        throw const FormatException('Repeated reel continuation');
      }
      final seen = _items.map((video) => video.id).toSet();
      setState(() {
        _usedCursors.add(cursor);
        _items.addAll(page.items.where((video) => !seen.contains(video.id)));
        _cursor = page.nextCursor;
        _loadingMore = false;
      });
    } catch (error) {
      if (!_current(scope, generation)) return;
      setState(() {
        if (error is ApiException &&
            (error.status == 403 || error.status == 404)) {
          _items.clear();
          _cursor = null;
          _error = error;
          _moreError = null;
        } else {
          _moreError = error;
          _restartRequired =
              error is ApiException &&
              error.status == 400 &&
              error.code == 'INVALID_CURSOR';
        }
        _loadingMore = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final l10n = L10n.of(context);
    final scope = _scope, generation = _generation;
    if (scope == null || scope != _readScope()) return const SizedBox.shrink();
    bool current() => _current(scope, generation);
    if (_loading) {
      return Semantics(
        label: l10n.profileReelsLoading,
        child: const LoadingState(),
      );
    }
    final error = _error;
    if (error != null) {
      return ListView(
        children: [ErrorStateView(error: error, onRetry: _loadFirst)],
      );
    }
    if (_items.isEmpty && _cursor == null) {
      return ListView(
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(vertical: Space.x40),
            child: EmptyStateView(
              icon: Icons.movie_outlined,
              title: l10n.profileReelsEmptyTitle,
              message: scope.owner == scope.target
                  ? l10n.profileReelsEmptyOwn
                  : l10n.profileReelsEmptyOther,
            ),
          ),
        ],
      );
    }
    return NotificationListener<ScrollNotification>(
      onNotification: (notification) {
        if (current() &&
            notification.metrics.extentAfter < 400 &&
            _cursor != null &&
            _moreError == null &&
            _items.isNotEmpty) {
          _loadMore();
        }
        return false;
      },
      child: CustomScrollView(
        key: ValueKey(('profile-reels', scope, generation)),
        slivers: [
          SliverPadding(
            padding: const EdgeInsets.all(Space.x4),
            sliver: SliverGrid(
              gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                crossAxisCount: 3,
                mainAxisSpacing: Space.x4,
                crossAxisSpacing: Space.x4,
                childAspectRatio: 9 / 16,
              ),
              delegate: SliverChildBuilderDelegate(
                (context, index) =>
                    _ReelTile(video: _items[index], scopeCurrent: current),
                childCount: _items.length,
              ),
            ),
          ),
          if (_cursor != null && !_loadingMore && _moreError == null)
            SliverToBoxAdapter(
              child: Center(
                child: TextButton(
                  onPressed: _loadMore,
                  child: Text(l10n.ownListLoadMore),
                ),
              ),
            ),
          SliverToBoxAdapter(
            child: PaginationFooter(
              isLoading: _loadingMore,
              error: _moreError,
              onRetry: _restartRequired ? _loadFirst : _loadMore,
              hasMore: _cursor != null,
            ),
          ),
        ],
      ),
    );
  }
}

class _ReelTile extends StatelessWidget {
  const _ReelTile({required this.video, required this.scopeCurrent});

  final ShortVideo video;
  final bool Function() scopeCurrent;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final poster =
        video.cover?.renditionFor(targetWidth: 240)?.url ??
        video.media?.poster?.url;
    final caption = video.caption?.trim() ?? '';
    final label = caption.isNotEmpty
        ? l10n.profileReelsTileLabel(
            caption.length > 80 ? caption.substring(0, 80) : caption,
          )
        : l10n.profileReelsTileUntitled(
            relativeTimeOf(context, video.createdAt),
          );
    return Semantics(
      button: true,
      label: label,
      excludeSemantics: true,
      child: Material(
        color: colors.surfaceSunken,
        borderRadius: BorderRadius.circular(Radii.md),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: () {
            if (scopeCurrent()) context.push('/p/${video.postId}');
          },
          child: Stack(
            fit: StackFit.expand,
            children: [
              if (poster != null)
                CachedNetworkImage(
                  imageUrl: poster,
                  fit: BoxFit.cover,
                  errorWidget: (context, url, error) =>
                      Icon(Icons.movie_outlined, color: colors.textSubtle),
                )
              else
                Icon(Icons.movie_outlined, color: colors.textSubtle),
              PositionedDirectional(
                start: Space.x4,
                bottom: Space.x4,
                child: Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: Space.x4,
                    vertical: 2,
                  ),
                  decoration: BoxDecoration(
                    color: Colors.black54,
                    borderRadius: BorderRadius.circular(Radii.sm),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Icon(
                        Icons.play_arrow,
                        size: 14,
                        color: Colors.white,
                      ),
                      Text(
                        compactCount(video.viewCount),
                        style: const TextStyle(
                          color: Colors.white,
                          fontSize: 11,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
