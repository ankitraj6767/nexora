import 'package:flutter/material.dart';

import '../../models/feed.dart';
import '../../models/post.dart';
import '../../services/services.dart';
import '../../theme/brand.dart';
import '../../widgets/states.dart';
import 'post_card.dart';

/// The home surface: three feeds behind a tab bar. Home is ranked; Following and Friends are strictly
/// chronological, because a user who wants a non-ranked feed needs somewhere that genuinely is one.
class FeedScreen extends StatelessWidget {
  const FeedScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final services = NexoraScope.of(context);
    return DefaultTabController(
      length: 3,
      child: Scaffold(
        appBar: AppBar(
          title: Text(Brand.name),
          bottom: const TabBar(
            tabs: [
              Tab(text: 'For you'),
              Tab(text: 'Following'),
              Tab(text: 'Friends'),
            ],
          ),
        ),
        body: TabBarView(
          children: [
            FeedList(key: const ValueKey('home'), loader: services.feed.home),
            FeedList(key: const ValueKey('following'), loader: services.feed.following),
            FeedList(key: const ValueKey('friends'), loader: services.feed.friends),
          ],
        ),
      ),
    );
  }
}

typedef FeedLoader = Future<FeedPage> Function({DateTime? before, int limit});

/// A paginated, refreshable, optimistically-reacting feed list. One implementation serves all three
/// tabs; the only difference is which [loader] it calls.
class FeedList extends StatefulWidget {
  const FeedList({super.key, required this.loader});

  final FeedLoader loader;

  @override
  State<FeedList> createState() => _FeedListState();
}

class _FeedListState extends State<FeedList> with AutomaticKeepAliveClientMixin {
  final _scroll = ScrollController();
  final List<Post> _posts = [];

  DateTime? _cursor;
  bool _hasMore = true;
  bool _loading = false;
  bool _loadingMore = false;
  Object? _error;

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(_onScroll);
    _load();
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  void _onScroll() {
    if (_scroll.position.pixels >= _scroll.position.maxScrollExtent - 400) {
      _loadMore();
    }
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final page = await widget.loader(before: null, limit: 20);
      if (!mounted) return;
      setState(() {
        _posts
          ..clear()
          ..addAll(page.items);
        _cursor = page.nextCursor;
        _hasMore = page.hasMore;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e;
        _loading = false;
      });
    }
  }

  Future<void> _refresh() async {
    try {
      final page = await widget.loader(before: null, limit: 20);
      if (!mounted) return;
      setState(() {
        _posts
          ..clear()
          ..addAll(page.items);
        _cursor = page.nextCursor;
        _hasMore = page.hasMore;
        _error = null;
      });
    } catch (_) {
      // Keep whatever is already shown; a failed refresh should not blank the list.
    }
  }

  Future<void> _loadMore() async {
    if (_loadingMore || !_hasMore || _cursor == null || _loading) return;
    setState(() => _loadingMore = true);
    try {
      final page = await widget.loader(before: _cursor, limit: 20);
      if (!mounted) return;
      setState(() {
        _posts.addAll(page.items);
        _cursor = page.nextCursor;
        _hasMore = page.hasMore;
        _loadingMore = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() => _loadingMore = false);
    }
  }

  Future<void> _toggleLike(Post post) async {
    final services = NexoraScope.of(context);
    final wasLiked = post.viewerReaction != null;

    // Optimistic: flip immediately, reconcile after.
    setState(() {
      if (wasLiked) {
        post.viewerReaction = null;
        post.reactionCount = post.reactionCount > 0 ? post.reactionCount - 1 : 0;
      } else {
        post.viewerReaction = 'LIKE';
        post.reactionCount = post.reactionCount + 1;
      }
    });

    try {
      if (wasLiked) {
        await services.posts.unreact(post.id);
      } else {
        await services.posts.react(post.id, 'LIKE');
      }
    } catch (_) {
      // Roll back on failure — the security/consistency rule from brief §81.
      if (!mounted) return;
      setState(() {
        if (wasLiked) {
          post.viewerReaction = 'LIKE';
          post.reactionCount = post.reactionCount + 1;
        } else {
          post.viewerReaction = null;
          post.reactionCount = post.reactionCount > 0 ? post.reactionCount - 1 : 0;
        }
      });
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Couldn\u2019t update your reaction. Try again.')),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);

    if (_loading) return const LoadingState();
    if (_error != null && _posts.isEmpty) {
      return ErrorStateView(error: _error!, onRetry: _load);
    }
    if (_posts.isEmpty) {
      return RefreshIndicator(
        onRefresh: _refresh,
        child: ListView(
          children: const [
            SizedBox(height: 120),
            EmptyStateView(
              title: 'Nothing here yet',
              message: 'Follow people and join communities to fill your feed.',
              icon: Icons.dynamic_feed_outlined,
            ),
          ],
        ),
      );
    }

    return RefreshIndicator(
      onRefresh: _refresh,
      child: ListView.builder(
        controller: _scroll,
        itemCount: _posts.length + (_hasMore ? 1 : 0),
        itemBuilder: (context, index) {
          if (index >= _posts.length) {
            return const Padding(
              padding: EdgeInsets.all(16),
              child: Center(child: CircularProgressIndicator()),
            );
          }
          final post = _posts[index];
          return PostCard(post: post, onToggleLike: () => _toggleLike(post));
        },
      ),
    );
  }
}
