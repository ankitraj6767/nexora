import 'package:flutter/material.dart';

import '../../models/post.dart';
import '../../models/profile.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';
import '../home/post_card.dart';

/// The signed-in user's own profile: identity header, follower/following/friend counts, their posts,
/// and account actions. The header reads from the [SessionController], so an edit elsewhere reflects
/// here without a refetch.
class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key});

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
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
      final posts = await NexoraScope.of(context).posts.mine(limit: 20);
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

  Future<void> _confirmSignOut() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Sign out?'),
        content: const Text('You\u2019ll need to sign in again to use Nexora.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Sign out')),
        ],
      ),
    );
    if (confirmed == true && mounted) {
      await NexoraScope.of(context).session.signOut();
    }
  }

  @override
  Widget build(BuildContext context) {
    final session = NexoraScope.of(context).session;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Profile'),
        actions: [
          IconButton(
            onPressed: _confirmSignOut,
            icon: const Icon(Icons.logout),
            tooltip: 'Sign out',
          ),
        ],
      ),
      body: ListenableBuilder(
        listenable: session,
        builder: (context, _) {
          final me = session.me;
          if (me == null) return const LoadingState();
          return RefreshIndicator(
            onRefresh: _load,
            child: ListView(
              children: [
                _header(me),
                const Divider(height: 1),
                ..._postsSection(),
              ],
            ),
          );
        },
      ),
    );
  }

  Widget _header(Profile me) {
    final colors = context.colors;
    return Padding(
      padding: const EdgeInsets.all(Space.x16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Avatar(label: me.title, seed: me.userId, size: 64),
              const SizedBox(width: Space.x16),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            me.displayName ?? me.title,
                            style: Theme.of(context).textTheme.titleLarge,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        if (me.verified) ...[
                          const SizedBox(width: Space.x6),
                          Icon(Icons.verified, size: 18, color: colors.accent),
                        ],
                      ],
                    ),
                    if (me.handle != null)
                      Text('@${me.handle}', style: TextStyle(color: colors.textMuted)),
                  ],
                ),
              ),
            ],
          ),
          if (me.bio != null && me.bio!.isNotEmpty) ...[
            const SizedBox(height: Space.x12),
            Text(me.bio!),
          ],
          const SizedBox(height: Space.x16),
          Row(
            children: [
              _stat(compactCount(me.followerCount), 'Followers'),
              _stat(compactCount(me.followingCount), 'Following'),
              _stat(compactCount(me.friendCount), 'Friends'),
            ],
          ),
        ],
      ),
    );
  }

  Widget _stat(String value, String label) {
    final colors = context.colors;
    return Padding(
      padding: const EdgeInsets.only(right: Space.x24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(value, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
          Text(label, style: TextStyle(color: colors.textMuted, fontSize: 12)),
        ],
      ),
    );
  }

  List<Widget> _postsSection() {
    if (_loading) {
      return const [Padding(padding: EdgeInsets.all(32), child: LoadingState())];
    }
    if (_error != null && _posts.isEmpty) {
      return [ErrorStateView(error: _error!, onRetry: _load)];
    }
    if (_posts.isEmpty) {
      return const [
        Padding(
          padding: EdgeInsets.symmetric(vertical: 48),
          child: EmptyStateView(
            title: 'No posts yet',
            message: 'Your posts will appear here.',
            icon: Icons.article_outlined,
          ),
        ),
      ];
    }
    return _posts
        .map((post) => PostCard(post: post, onToggleLike: () => _toggleLike(post)))
        .toList();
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
}
