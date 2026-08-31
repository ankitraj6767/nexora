import 'package:flutter/material.dart';

import '../../models/post.dart';
import '../../services/services.dart';
import '../../widgets/states.dart';
import '../home/post_card.dart';

/// Discover: the newest public posts. Honestly not a ranked recommendation surface — the API's
/// `/posts/public` is chronological public content, and this does not pretend otherwise.
class DiscoverScreen extends StatefulWidget {
  const DiscoverScreen({super.key});

  @override
  State<DiscoverScreen> createState() => _DiscoverScreenState();
}

class _DiscoverScreenState extends State<DiscoverScreen> {
  final List<Post> _posts = [];
  bool _loading = true;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final posts = await NexoraScope.of(context).posts.publicRecent(limit: 30);
      if (!mounted) return;
      setState(() {
        _posts
          ..clear()
          ..addAll(posts);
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

  Future<void> _toggleLike(Post post) async {
    final services = NexoraScope.of(context);
    final wasLiked = post.viewerReaction != null;
    setState(() {
      post.viewerReaction = wasLiked ? null : 'LIKE';
      post.reactionCount = wasLiked
          ? (post.reactionCount > 0 ? post.reactionCount - 1 : 0)
          : post.reactionCount + 1;
    });
    try {
      if (wasLiked) {
        await services.posts.unreact(post.id);
      } else {
        await services.posts.react(post.id, 'LIKE');
      }
    } catch (_) {
      if (!mounted) return;
      setState(() {
        post.viewerReaction = wasLiked ? 'LIKE' : null;
        post.reactionCount = wasLiked
            ? post.reactionCount + 1
            : (post.reactionCount > 0 ? post.reactionCount - 1 : 0);
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Discover')),
      body: _buildBody(),
    );
  }

  Widget _buildBody() {
    if (_loading) return const LoadingState();
    if (_error != null && _posts.isEmpty) {
      return ErrorStateView(error: _error!, onRetry: _load);
    }
    return RefreshIndicator(
      onRefresh: _load,
      child: _posts.isEmpty
          ? ListView(
              children: const [
                SizedBox(height: 120),
                EmptyStateView(
                  title: 'Nothing to discover yet',
                  message: 'Public posts from across Nexora will show up here.',
                  icon: Icons.explore_outlined,
                ),
              ],
            )
          : ListView.builder(
              itemCount: _posts.length,
              itemBuilder: (context, index) {
                final post = _posts[index];
                return PostCard(post: post, onToggleLike: () => _toggleLike(post));
              },
            ),
    );
  }
}
