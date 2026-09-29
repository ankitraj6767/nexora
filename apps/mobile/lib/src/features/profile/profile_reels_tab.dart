import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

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

class _ProfileReelsTabState extends State<ProfileReelsTab> with AutomaticKeepAliveClientMixin {
  final List<ShortVideo> _items = [];
  String? _cursor;
  bool _loading = true;
  bool _loadingMore = false;
  Object? _error;
  Object? _moreError;

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _loadFirst();
    });
  }

  Future<void> _loadFirst() async {
    final stories = NexoraScope.of(context).stories;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final page = await stories.reelsByAuthor(widget.profile.userId, limit: 18);
      if (!mounted) return;
      setState(() {
        _items
          ..clear()
          ..addAll(page.items);
        _cursor = page.nextCursor;
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _loadMore() async {
    final cursor = _cursor;
    if (cursor == null || _loadingMore) return;
    final stories = NexoraScope.of(context).stories;
    setState(() {
      _loadingMore = true;
      _moreError = null;
    });
    try {
      final page = await stories.reelsByAuthor(widget.profile.userId, cursor: cursor, limit: 18);
      if (!mounted) return;
      final seen = _items.map((video) => video.id).toSet();
      setState(() {
        _items.addAll(page.items.where((video) => !seen.contains(video.id)));
        _cursor = page.nextCursor;
        _loadingMore = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _moreError = error;
        _loadingMore = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final l10n = L10n.of(context);
    if (_loading) {
      return Semantics(label: l10n.profileReelsLoading, child: const LoadingState());
    }
    final error = _error;
    if (error != null) {
      return ListView(children: [ErrorStateView(error: error, onRetry: _loadFirst)]);
    }
    if (_items.isEmpty) {
      return ListView(
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(vertical: Space.x40),
            child: EmptyStateView(
              icon: Icons.movie_outlined,
              title: l10n.profileReelsEmptyTitle,
              message: widget.profile.isSelf ? l10n.profileReelsEmptyOwn : l10n.profileReelsEmptyOther,
            ),
          ),
        ],
      );
    }
    return NotificationListener<ScrollNotification>(
      onNotification: (notification) {
        if (notification.metrics.extentAfter < 400 && _cursor != null && _moreError == null) _loadMore();
        return false;
      },
      child: CustomScrollView(
        key: const PageStorageKey('profile-reels'),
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
                (context, index) => _ReelTile(video: _items[index]),
                childCount: _items.length,
              ),
            ),
          ),
          SliverToBoxAdapter(
            child: PaginationFooter(
              isLoading: _loadingMore,
              error: _moreError,
              onRetry: _loadMore,
              hasMore: _cursor != null,
            ),
          ),
        ],
      ),
    );
  }
}

class _ReelTile extends StatelessWidget {
  const _ReelTile({required this.video});

  final ShortVideo video;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final poster = video.cover?.renditionFor(targetWidth: 240)?.url ?? video.media?.poster?.url;
    final caption = video.caption?.trim() ?? '';
    final label = caption.isNotEmpty
        ? l10n.profileReelsTileLabel(caption.length > 80 ? caption.substring(0, 80) : caption)
        : l10n.profileReelsTileUntitled(relativeTimeOf(context, video.createdAt));
    return Semantics(
      button: true,
      label: label,
      excludeSemantics: true,
      child: Material(
        color: colors.surfaceSunken,
        borderRadius: BorderRadius.circular(Radii.md),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: () => context.push('/p/${video.postId}'),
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
                  padding: const EdgeInsets.symmetric(horizontal: Space.x4, vertical: 2),
                  decoration: BoxDecoration(
                    color: Colors.black54,
                    borderRadius: BorderRadius.circular(Radii.sm),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Icon(Icons.play_arrow, size: 14, color: Colors.white),
                      Text(
                        compactCount(video.viewCount),
                        style: const TextStyle(color: Colors.white, fontSize: 11),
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
