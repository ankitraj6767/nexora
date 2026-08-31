import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';

import '../../models/post.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/post_body.dart';
import '../../widgets/post_media.dart';
import '../../widgets/reaction_bar.dart';
import '../../widgets/states.dart';
import '../moderation/report_sheet.dart';

/// One post, everywhere it appears.
///
/// Owns its own actions rather than taking a callback per action. Twelve callbacks would mean every
/// caller re-implements reacting, saving, reporting and blocking, and the fourth caller would get one of
/// them subtly wrong — the feed would roll back a failed reaction and the profile would not.
///
/// **Optimistic where it is safe, and only there.** Reactions, bookmarks and shares flip locally and roll
/// back on refusal (brief §81). Nothing that changes visibility or safety does: a block, a report and an
/// audience change wait for the server, because showing those as done before they are is a lie about the
/// user's own safety.
class PostCard extends StatefulWidget {
  const PostCard({
    super.key,
    required this.post,
    this.onChanged,
    this.onRemoved,
    this.isDetail = false,
    this.showThreadLine = false,
  });

  final Post post;

  /// Called after a change the parent may want to persist or re-sort on.
  final VoidCallback? onChanged;

  /// Called when the post should leave the list — deleted, hidden, or its author blocked.
  final VoidCallback? onRemoved;

  /// In detail mode the body is never truncated and the card does not navigate on tap.
  final bool isDetail;

  final bool showThreadLine;

  @override
  State<PostCard> createState() => _PostCardState();
}

class _PostCardState extends State<PostCard> {
  bool _busy = false;

  Post get _post => widget.post;

  Services get _services => NexoraScope.of(context);

  // ------------------------------------------------------------------ actions

  /// Tap reacts with the default type; long-press opens the picker.
  ///
  /// The default is the *first configured* type rather than a hardcoded `LIKE`, so a deployment that
  /// reorders or renames its reactions gets a sensible tap action without an app change.
  Future<void> _toggleDefaultReaction() async {
    final types = await _services.reactions.types();
    if (!mounted) return;
    final fallback = types.isEmpty ? 'LIKE' : types.first.key;
    final current = _post.viewerReaction;
    await _applyReaction(current == null ? fallback : null);
  }

  Future<void> _openReactionPicker() async {
    final types = await _services.reactions.types();
    if (!mounted) return;
    final chosen = await showReactionPicker(context, types: types, current: _post.viewerReaction);
    // null means the sheet was dismissed; empty string means "remove", which is a decision.
    if (chosen == null) return;
    await _applyReaction(chosen.isEmpty ? null : chosen);
  }

  Future<void> _applyReaction(String? next) async {
    final previous = _post.viewerReaction;
    if (previous == next) return;

    setState(() {
      _post.viewerReaction = next;
      // Changing type *moves* the reaction rather than adding one, so the count only shifts when the
      // viewer's participation changes.
      if (previous == null && next != null) _post.reactionCount += 1;
      if (previous != null && next == null) {
        _post.reactionCount = (_post.reactionCount - 1).clamp(0, 1 << 31);
      }
    });
    widget.onChanged?.call();

    try {
      if (next == null) {
        await _services.reactions.unreact(targetType: 'POST', targetId: _post.id);
      } else {
        await _services.reactions
            .react(targetType: 'POST', targetId: _post.id, reactionType: next);
      }
      _services.analytics.record('reaction_added', properties: {
        'postId': _post.id,
        'reactionType': next,
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _post.viewerReaction = previous;
        if (previous == null && next != null) {
          _post.reactionCount = (_post.reactionCount - 1).clamp(0, 1 << 31);
        }
        if (previous != null && next == null) _post.reactionCount += 1;
      });
      widget.onChanged?.call();
      showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _toggleBookmark() async {
    final wasSaved = _post.viewerBookmarked;
    setState(() => _post.viewerBookmarked = !wasSaved);
    widget.onChanged?.call();
    try {
      if (wasSaved) {
        await _services.posts.removeBookmark(_post.id);
      } else {
        await _services.posts.bookmark(_post.id);
      }
      if (mounted) {
        showMessage(context, wasSaved ? 'Removed from saved' : 'Saved');
      }
    } catch (error) {
      if (!mounted) return;
      setState(() => _post.viewerBookmarked = wasSaved);
      widget.onChanged?.call();
      showMessage(context, describeError(error), isError: true);
    }
  }

  void _openComments() {
    // Detail mode is already the comment surface, so tapping there scrolls rather than pushing a second
    // copy of the same screen onto the stack.
    if (widget.isDetail) return;
    context.push('/p/${_post.id}');
  }

  /// Opens the byline's target: a page for a page post, a profile otherwise.
  ///
  /// Does nothing when the server withheld the identity — a deleted account, or a page unpublished after
  /// it posted. Silence is right here: there is no destination, and pushing a route built from an id would
  /// land on "not found" instead.
  void _openAuthor() {
    final route = _post.bylineRoute;
    if (route == null) return;
    context.push(route);
  }

  Future<void> _share() async {
    final action = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (_post.allowReshare) ...[
              ListTile(
                leading: const Icon(Icons.repeat),
                title: const Text('Repost'),
                subtitle: const Text('Share this with your followers'),
                onTap: () => Navigator.of(context).pop('repost'),
              ),
              ListTile(
                leading: const Icon(Icons.format_quote),
                title: const Text('Quote'),
                subtitle: const Text('Add your own words'),
                onTap: () => Navigator.of(context).pop('quote'),
              ),
            ] else
              const ListTile(
                leading: Icon(Icons.repeat),
                // Stated rather than silently absent: the author turned resharing off, and that is
                // information, not a missing feature.
                title: Text('Resharing is off'),
                subtitle: Text('The author turned off reposts for this post.'),
                enabled: false,
              ),
            ListTile(
              leading: const Icon(Icons.link),
              title: const Text('Copy link'),
              onTap: () => Navigator.of(context).pop('copy'),
            ),
          ],
        ),
      ),
    );
    if (action == null || !mounted) return;

    switch (action) {
      case 'copy':
        await _copyLink();
        break;
      case 'repost':
        await _repost();
        break;
      case 'quote':
        if (!mounted) return;
        context.push('/compose', extra: {'quotePostId': _post.id});
        break;
    }
  }

  Future<void> _repost() async {
    setState(() {
      _busy = true;
      _post.shareCount += 1;
    });
    try {
      await _services.posts.share(_post.id);
      if (mounted) showMessage(context, 'Reposted');
      widget.onChanged?.call();
    } catch (error) {
      if (!mounted) return;
      setState(() => _post.shareCount = (_post.shareCount - 1).clamp(0, 1 << 31));
      showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _copyLink() async {
    // A canonical web URL rather than a deep link, because this is pasted into other apps and a
    // custom scheme would be dead everywhere but this phone. The web client serves /p/{id}.
    await Clipboard.setData(ClipboardData(text: 'https://nexora.app/p/${_post.id}'));
    if (mounted) showMessage(context, 'Link copied');
  }

  Future<void> _delete() async {
    final confirmed = await confirmDestructive(
      context,
      title: 'Delete this post?',
      message: 'This can\u2019t be undone.',
      confirmLabel: 'Delete',
    );
    if (!confirmed || !mounted) return;
    try {
      await _services.posts.delete(_post.id);
      if (!mounted) return;
      showMessage(context, 'Post deleted');
      widget.onRemoved?.call();
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _changeAudience() async {
    final chosen = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Padding(
              padding: EdgeInsets.all(Space.x16),
              child: Text(
                'Who can see this? Narrowing it removes the post from feeds it has already reached.',
                style: TextStyle(fontSize: 13),
              ),
            ),
            for (final value in const ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE'])
              ListTile(
                title: Text(audienceLabel(value)),
                trailing: _post.audience == value ? const Icon(Icons.check) : null,
                onTap: () => Navigator.of(context).pop(value),
              ),
          ],
        ),
      ),
    );
    if (chosen == null || chosen == _post.audience || !mounted) return;
    try {
      await _services.posts.changeAudience(_post.id, chosen);
      if (!mounted) return;
      showMessage(context, 'Audience updated');
      widget.onChanged?.call();
      // Reloaded by the parent rather than patched locally: the server may narrow further than asked
      // (an account-level ceiling applies), so the requested value is not necessarily the result.
      widget.onRemoved?.call();
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _notInterested() async {
    try {
      await _services.discovery.feedSignal('NOT_INTERESTED', postId: _post.id);
      if (!mounted) return;
      showMessage(context, 'We\u2019ll show you less like this');
      widget.onRemoved?.call();
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _hidePost() async {
    try {
      await _services.discovery.feedSignal('HIDE_POST', postId: _post.id);
      if (!mounted) return;
      widget.onRemoved?.call();
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _muteAuthor() async {
    try {
      await _services.social.mute(_post.authorId);
      if (!mounted) return;
      showMessage(context, 'Muted. They won\u2019t know.');
      widget.onRemoved?.call();
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _blockAuthor() async {
    final name = _authorTitle;
    final confirmed = await confirmDestructive(
      context,
      title: 'Block $name?',
      message: 'You won\u2019t see each other anywhere on Nexora. This also removes any follows '
          'between you, and unblocking does not restore them.',
      confirmLabel: 'Block',
    );
    if (!confirmed || !mounted) return;
    try {
      await _services.social.block(_post.authorId);
      if (!mounted) return;
      showMessage(context, 'Blocked');
      widget.onRemoved?.call();
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _report() async {
    final filed = await showReportSheet(
      context,
      targetType: 'POST',
      targetId: _post.id,
      subjectName: _authorTitle,
      sourceSurface: widget.isDetail ? 'POST_DETAIL' : 'FEED',
    );
    if (filed == true && mounted) widget.onRemoved?.call();
  }

  Future<void> _openOverflow() async {
    final isOwn = _post.isOwn;
    final action = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: Icon(_post.viewerBookmarked ? Icons.bookmark : Icons.bookmark_border),
              title: Text(_post.viewerBookmarked ? 'Remove from saved' : 'Save'),
              onTap: () => Navigator.of(context).pop('bookmark'),
            ),
            ListTile(
              leading: const Icon(Icons.link),
              title: const Text('Copy link'),
              onTap: () => Navigator.of(context).pop('copy'),
            ),
            if (isOwn) ...[
              ListTile(
                leading: const Icon(Icons.visibility_outlined),
                title: const Text('Change who can see this'),
                onTap: () => Navigator.of(context).pop('audience'),
              ),
              ListTile(
                leading: const Icon(Icons.delete_outline),
                title: const Text('Delete'),
                onTap: () => Navigator.of(context).pop('delete'),
              ),
            ] else ...[
              ListTile(
                leading: const Icon(Icons.thumb_down_outlined),
                title: const Text('Not interested'),
                onTap: () => Navigator.of(context).pop('notInterested'),
              ),
              ListTile(
                leading: const Icon(Icons.visibility_off_outlined),
                title: const Text('Hide this post'),
                onTap: () => Navigator.of(context).pop('hide'),
              ),
              ListTile(
                leading: const Icon(Icons.volume_off_outlined),
                title: Text('Mute $_authorTitle'),
                subtitle: const Text('You stop seeing them. They aren\u2019t told.'),
                onTap: () => Navigator.of(context).pop('mute'),
              ),
              ListTile(
                leading: const Icon(Icons.block),
                title: Text('Block $_authorTitle'),
                onTap: () => Navigator.of(context).pop('block'),
              ),
              ListTile(
                leading: const Icon(Icons.flag_outlined),
                title: const Text('Report'),
                onTap: () => Navigator.of(context).pop('report'),
              ),
            ],
          ],
        ),
      ),
    );
    if (action == null || !mounted) return;

    switch (action) {
      case 'bookmark':
        await _toggleBookmark();
      case 'copy':
        await _copyLink();
      case 'audience':
        await _changeAudience();
      case 'delete':
        await _delete();
      case 'notInterested':
        await _notInterested();
      case 'hide':
        await _hidePost();
      case 'mute':
        await _muteAuthor();
      case 'block':
        await _blockAuthor();
      case 'report':
        await _report();
    }
  }

  String get _authorTitle => _post.bylineTitle;

  // -------------------------------------------------------------------- build

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final reacted = _post.viewerReaction != null;
    final reactionKey = _post.viewerReaction;

    final card = Container(
      decoration: BoxDecoration(
        color: colors.surface,
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      padding: const EdgeInsets.fromLTRB(Space.x16, Space.x16, Space.x8, Space.x4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _header(context),
          if (_post.body.isNotEmpty) ...[
            const SizedBox(height: Space.x12),
            Padding(
              padding: const EdgeInsets.only(right: Space.x8),
              child: PostBody(
                body: _post.body,
                entities: _post.entities,
                maxLines: widget.isDetail ? null : 12,
                onOpenUser: (userId) => context.push('/u/$userId'),
                onOpenHashtag: (tag) => context.push('/search?q=${Uri.encodeQueryComponent('#$tag')}'),
                onOpenLink: (url) => _copyExternal(url),
              ),
            ),
          ],
          if (_post.hasMedia) ...[
            const SizedBox(height: Space.x12),
            Padding(
              padding: const EdgeInsets.only(right: Space.x8),
              child: PostMediaGrid(
                media: _post.media,
                onTap: (index) => Navigator.of(context).push(
                  MaterialPageRoute(
                    builder: (_) => MediaViewerScreen(media: _post.media, initialIndex: index),
                  ),
                ),
              ),
            ),
          ],
          if (_post.poll != null) ...[
            const SizedBox(height: Space.x12),
            Padding(
              padding: const EdgeInsets.only(right: Space.x8),
              child: PollView(poll: _post.poll!),
            ),
          ],
          if (_post.originalPost != null) ...[
            const SizedBox(height: Space.x12),
            _QuotedPost(post: _post.originalPost!),
          ],
          if (_post.locationName != null && _post.locationName!.isNotEmpty) ...[
            const SizedBox(height: Space.x8),
            Row(
              children: [
                Icon(Icons.place_outlined, size: 14, color: colors.textSubtle),
                const SizedBox(width: Space.x4),
                Text(
                  _post.locationName!,
                  style: TextStyle(color: colors.textSubtle, fontSize: 12),
                ),
              ],
            ),
          ],
          const SizedBox(height: Space.x4),
          _actions(context, reacted, reactionKey),
        ],
      ),
    );

    if (widget.isDetail) return card;

    return Semantics(
      button: true,
      label: 'Post by $_authorTitle',
      child: InkWell(onTap: _openComments, child: card),
    );
  }

  Widget _header(BuildContext context) {
    final colors = context.colors;
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        GestureDetector(
          onTap: _openAuthor,
          child: Avatar(label: _authorTitle, seed: _post.authorId),
        ),
        const SizedBox(width: Space.x12),
        Expanded(
          child: GestureDetector(
            onTap: _openAuthor,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Flexible(
                      child: Text(
                        _authorTitle,
                        style: const TextStyle(fontWeight: FontWeight.w600),
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    if (_post.authorPage?.verified ?? false) ...[
                      const SizedBox(width: Space.x4),
                      // Semantic label rather than a bare glyph: a tick is meaningless to a screen reader,
                      // and verification is exactly the kind of claim a non-sighted reader needs to hear.
                      Semantics(
                        label: 'Verified page',
                        child: Icon(Icons.verified, size: 14, color: colors.accent),
                      ),
                    ],
                    const SizedBox(width: Space.x6),
                    Text(
                      relativeTime(_post.createdAt),
                      style: TextStyle(color: colors.textSubtle, fontSize: 12),
                    ),
                    if (_post.editedAt != null) ...[
                      const SizedBox(width: Space.x4),
                      Text(
                        '· edited',
                        style: TextStyle(color: colors.textSubtle, fontSize: 12),
                      ),
                    ],
                  ],
                ),
                Text(
                  // The subtitle is null when the server withheld the identity, and the audience alone is
                  // then the whole line rather than a stray leading separator.
                  [_post.bylineSubtitle, audienceLabel(_post.audience)]
                      .whereType<String>()
                      .join(' · '),
                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                  overflow: TextOverflow.ellipsis,
                ),
              ],
            ),
          ),
        ),
        if (_post.pendingApproval)
          Pill(
            label: 'Under review',
            color: colors.warning,
            background: colors.warningSubtle,
          ),
        IconButton(
          onPressed: _busy ? null : _openOverflow,
          iconSize: 18,
          visualDensity: VisualDensity.compact,
          tooltip: 'More options',
          icon: Icon(Icons.more_horiz, color: colors.textMuted),
        ),
      ],
    );
  }

  Widget _actions(BuildContext context, bool reacted, String? reactionKey) {
    final colors = context.colors;
    return Row(
      children: [
        ActionButton(
          icon: reacted ? ReactionVisuals.icon(reactionKey!) : Icons.thumb_up_alt_outlined,
          label: compactCount(_post.reactionCount),
          active: reacted,
          activeColor: reacted ? ReactionVisuals.colour(context, reactionKey!) : null,
          onTap: _busy ? null : _toggleDefaultReaction,
          onLongPress: _busy ? null : _openReactionPicker,
          semanticLabel: reacted
              ? 'Your reaction: ${ReactionVisuals.label(reactionKey!)}. Long press to change.'
              : 'React. Long press for more reactions.',
        ),
        ActionButton(
          icon: Icons.mode_comment_outlined,
          label: compactCount(_post.commentCount),
          onTap: _openComments,
          semanticLabel: 'Comments',
        ),
        ActionButton(
          icon: Icons.repeat,
          label: compactCount(_post.shareCount),
          onTap: _busy ? null : _share,
          semanticLabel: 'Share',
        ),
        const Spacer(),
        ActionButton(
          icon: _post.viewerBookmarked ? Icons.bookmark : Icons.bookmark_border,
          label: '',
          active: _post.viewerBookmarked,
          onTap: _busy ? null : _toggleBookmark,
          semanticLabel: _post.viewerBookmarked ? 'Remove from saved' : 'Save',
        ),
        if (_post.hasPendingMedia)
          Padding(
            padding: const EdgeInsets.only(right: Space.x8),
            child: Tooltip(
              message: 'Media still processing',
              child: Icon(Icons.hourglass_top, size: 14, color: colors.textSubtle),
            ),
          ),
      ],
    );
  }

  Future<void> _copyExternal(String url) async {
    // Deliberately copies rather than launching. Opening an arbitrary URL from user content needs
    // `url_launcher` plus a decision about what to do with non-http schemes; copying is useful today and
    // makes no promise the app cannot keep.
    await Clipboard.setData(ClipboardData(text: url));
    if (mounted) showMessage(context, 'Link copied');
  }
}

/// The quoted post inside a quote repost. Not interactive: its own actions belong to its own card, and
/// nesting a full action bar inside a card produces two reaction buttons a tap apart.
class _QuotedPost extends StatelessWidget {
  const _QuotedPost({required this.post});

  final Post post;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final title = post.bylineTitle;

    return GestureDetector(
      onTap: () => context.push('/p/${post.id}'),
      child: Container(
        margin: const EdgeInsets.only(right: Space.x8),
        padding: const EdgeInsets.all(Space.x12),
        decoration: BoxDecoration(
          border: Border.all(color: colors.border),
          borderRadius: BorderRadius.circular(Radii.lg),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Avatar(label: title, seed: post.bylineSeed, size: 20),
                const SizedBox(width: Space.x8),
                Flexible(
                  child: Text(
                    title,
                    style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                const SizedBox(width: Space.x6),
                Text(
                  relativeTime(post.createdAt),
                  style: TextStyle(color: colors.textSubtle, fontSize: 11),
                ),
              ],
            ),
            if (post.body.isNotEmpty) ...[
              const SizedBox(height: Space.x8),
              Text(
                post.body,
                maxLines: 4,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontSize: 14, height: 1.4),
              ),
            ],
            if (post.hasMedia) ...[
              const SizedBox(height: Space.x8),
              Row(
                children: [
                  Icon(Icons.image_outlined, size: 13, color: colors.textSubtle),
                  const SizedBox(width: Space.x4),
                  Text(
                    post.media.length == 1 ? '1 photo' : '${post.media.length} photos',
                    style: TextStyle(color: colors.textSubtle, fontSize: 12),
                  ),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }
}
