import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/post.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/paged_list.dart';
import '../../widgets/states.dart';
import '../home/post_card.dart';

/// One hashtag: its header, a follow toggle, and its timeline.
///
/// The header is `GET /hashtags/{tag}` (`{tag, following, postCount}`), so the button's first state is the
/// server's own answer rather than a walk over the caller's followed tags. Following is
/// `PUT`/`DELETE /hashtags/{tag}/follow` and feeds the home ranking. The timeline is
/// `GET /hashtags/{tag}/posts`, newest first and cursor-paged, each post gated per viewer like every other
/// list — so the posts render as the same [PostCard] the feed uses, with every action it carries.
class HashtagScreen extends StatefulWidget {
  const HashtagScreen({super.key, required this.tag});

  /// Without the `#`.
  final String tag;

  @override
  State<HashtagScreen> createState() => _HashtagScreenState();
}

class _HashtagScreenState extends State<HashtagScreen> {
  final _listKey = GlobalKey<PagedListViewState<Post>>();

  HashtagSummary? _summary;
  bool? _following;
  bool _followBusy = false;
  bool _summaryFailed = false;

  String get _tag => widget.tag.replaceFirst(RegExp(r'^#+'), '').toLowerCase();

  @override
  void initState() {
    super.initState();
    _loadSummary();
  }

  Future<void> _loadSummary() async {
    setState(() => _summaryFailed = false);
    try {
      final summary = await NexoraScope.of(context).posts.hashtag(_tag);
      if (!mounted) return;
      setState(() {
        _summary = summary;
        // Absent only for an anonymous caller; a signed-in viewer who has not followed gets false.
        _following = summary.following ?? false;
      });
    } catch (_) {
      // The button still works; it just cannot say which way it currently points.
      if (mounted) setState(() => _summaryFailed = true);
    }
  }

  Future<void> _toggleFollow() async {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    final wasFollowing = _following ?? false;
    setState(() => _followBusy = true);
    try {
      final following =
          wasFollowing ? await services.posts.unfollowHashtag(_tag) : await services.posts.followHashtag(_tag);
      if (!mounted) return;
      setState(() {
        _following = following;
        _summaryFailed = false;
      });
      showMessage(context, following ? l10n.hashtagFollowed(_tag) : l10n.hashtagUnfollowed(_tag));
    } on ApiException catch (error) {
      if (mounted) showMessage(context, error.message, isError: true);
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _followBusy = false);
    }
  }

  Future<PageResult<Post>> _load(Object? cursor) async {
    final page = await NexoraScope.of(context).posts.hashtagPosts(_tag, cursor: cursor as String?);
    // `nextCursor == null` is the only end signal: a page trimmed by the gate can be short and still have more.
    return PageResult(page.items, nextCursor: page.nextCursor);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    return Scaffold(
      appBar: AppBar(title: Text('#$_tag')),
      body: PagedListView<Post>(
        key: _listKey,
        loader: _load,
        header: _header(context),
        emptyTitle: l10n.hashtagEmptyTitle(_tag),
        emptyMessage: l10n.hashtagEmptyBody,
        emptyIcon: Icons.tag,
        emptyAction: FilledButton(
          onPressed: () => context.push('/compose'),
          style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
          child: Text(l10n.actionPost),
        ),
        itemBuilder: (context, post, index) => PostCard(
          post: post,
          onChanged: () {},
          onRemoved: () => _listKey.currentState?.removeWhere((item) => item.id == post.id),
          onEdited: (updated) =>
              _listKey.currentState?.replaceWhere((item) => item.id == updated.id, updated),
        ),
      ),
    );
  }

  Widget _header(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final following = _following;
    final summary = _summary;
    final label = following == true ? l10n.hashtagUnfollow : l10n.hashtagFollow;
    // Held in a spinner only while the first answer is outstanding; after a failed read it still works.
    final waiting = following == null && !_summaryFailed;
    final String subtitle;
    if (_summaryFailed) {
      subtitle = l10n.hashtagFollowUnknown;
    } else if (summary != null && summary.postCount > 0) {
      subtitle = '${l10n.hashtagPostCount(summary.postCount)} · ${l10n.hashtagFollowExplainer}';
    } else {
      subtitle = l10n.hashtagFollowExplainer;
    }
    return Container(
      decoration: BoxDecoration(
        color: colors.surface,
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x12, Space.x16, Space.x12),
      child: Row(
        children: [
          Container(
            width: 48,
            height: 48,
            alignment: Alignment.center,
            decoration: BoxDecoration(color: colors.accentSubtle, shape: BoxShape.circle),
            child: Icon(Icons.tag, color: colors.accentText),
          ),
          const SizedBox(width: Space.x12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Semantics(
                  header: true,
                  child: Text('#${summary?.tag ?? _tag}',
                      style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 18),
                      overflow: TextOverflow.ellipsis),
                ),
                Text(
                  subtitle,
                  key: const Key('hashtag-subtitle'),
                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                ),
              ],
            ),
          ),
          const SizedBox(width: Space.x8),
          Semantics(
            button: true,
            toggled: following ?? false,
            label: following == true ? l10n.hashtagUnfollowLabel(_tag) : l10n.hashtagFollowLabel(_tag),
            excludeSemantics: true,
            child: following == true
                ? OutlinedButton(
                    key: const Key('hashtag-follow'),
                    onPressed: _followBusy ? null : _toggleFollow,
                    style: OutlinedButton.styleFrom(minimumSize: const Size(88, 48)),
                    child: _followBusy ? const _Spinner() : Text(label),
                  )
                : FilledButton(
                    key: const Key('hashtag-follow'),
                    onPressed: _followBusy || waiting ? null : _toggleFollow,
                    style: FilledButton.styleFrom(minimumSize: const Size(88, 48)),
                    child: _followBusy || waiting ? const _Spinner() : Text(label),
                  ),
          ),
        ],
      ),
    );
  }
}

class _Spinner extends StatelessWidget {
  const _Spinner();

  @override
  Widget build(BuildContext context) =>
      const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2));
}
