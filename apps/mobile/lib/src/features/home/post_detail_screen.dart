import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/comment.dart';
import '../../models/post.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/reaction_bar.dart';
import '../../widgets/states.dart';
import '../moderation/report_sheet.dart';
import 'post_card.dart';

/// A post and its comment thread.
///
/// The screen the feed's comment button now actually opens — it previously took a callback nobody passed,
/// so the button was inert on every surface in the app.
class PostDetailScreen extends StatefulWidget {
  const PostDetailScreen({super.key, required this.postId});

  final String postId;

  @override
  State<PostDetailScreen> createState() => _PostDetailScreenState();
}

class _PostDetailScreenState extends State<PostDetailScreen> {
  final _composer = TextEditingController();
  final _composerFocus = FocusNode();
  final _scrollController = ScrollController();

  Post? _post;
  List<Comment> _comments = const [];
  Object? _error;
  bool _loading = true;
  bool _sending = false;
  CommentSort _sort = CommentSort.relevant;

  /// Set when replying to a specific comment, so the composer knows its parent.
  Comment? _replyingTo;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _composer.dispose();
    _composerFocus.dispose();
    _scrollController.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    final services = NexoraScope.of(context);
    try {
      // Both in parallel: the thread does not depend on the post, and serialising them doubles the time
      // to first paint on a slow connection.
      final results = await Future.wait([
        services.posts.byId(widget.postId),
        services.comments.forPost(widget.postId, sort: _sort),
      ]);
      if (!mounted) return;
      setState(() {
        _post = results[0] as Post;
        _comments = results[1] as List<Comment>;
        _loading = false;
      });
      services.analytics.record('post_opened', properties: {'postId': widget.postId});
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _reloadComments() async {
    try {
      final comments =
          await NexoraScope.of(context).comments.forPost(widget.postId, sort: _sort);
      if (!mounted) return;
      setState(() => _comments = comments);
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _changeSort(CommentSort sort) async {
    setState(() => _sort = sort);
    await _reloadComments();
  }

  Future<void> _submitComment() async {
    final body = _composer.text.trim();
    if (body.isEmpty || _sending) return;

    setState(() => _sending = true);
    final services = NexoraScope.of(context);
    try {
      final created = await services.comments.create(
        widget.postId,
        body: body,
        parentCommentId: _replyingTo?.id,
      );
      if (!mounted) return;
      _composer.clear();
      setState(() {
        _replyingTo = null;
        _sending = false;
        final post = _post;
        if (post != null) post.commentCount += 1;
      });
      services.analytics.record('comment_created', properties: {'postId': widget.postId});

      // Reloaded rather than appended locally. A held comment comes back labelled, and appending an
      // unlabelled copy would tell its author it is public when it is not.
      await _reloadComments();
      if (created.pendingReview && mounted) {
        showMessage(context, L10n.of(context).postCommentHeld);
      }
    } catch (error) {
      if (!mounted) return;
      setState(() => _sending = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  void _startReply(Comment comment) {
    setState(() => _replyingTo = comment);
    _composerFocus.requestFocus();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final post = _post;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.postCommentsTitle)),
      body: _loading
          ? const SkeletonFeed(rows: 3)
          : _error != null && post == null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : post == null
                  ? EmptyStateView(
                      title: 'Post unavailable',
                      message: 'It may have been removed, or you may not have access to it.',
                      icon: Icons.visibility_off_outlined,
                    )
                  : Column(
                      children: [
                        Expanded(
                          child: RefreshIndicator(
                            onRefresh: _load,
                            child: ListView(
                              controller: _scrollController,
                              children: [
                                PostCard(
                                  post: post,
                                  isDetail: true,
                                  onChanged: () => setState(() {}),
                                  onRemoved: () {
                                    if (context.canPop()) context.pop();
                                  },
                                ),
                                _sortRow(context),
                                if (_comments.isEmpty)
                                  Padding(
                                    padding: const EdgeInsets.symmetric(vertical: Space.x40),
                                    child: EmptyStateView(
                                      title: l10n.postNoComments,
                                      message: post.canReply
                                          ? 'Be the first to say something.'
                                          : l10n.postRepliesOff,
                                      icon: Icons.mode_comment_outlined,
                                    ),
                                  )
                                else
                                  for (final comment in _comments)
                                    CommentTile(
                                      comment: comment,
                                      onReply: _startReply,
                                      onChanged: _reloadComments,
                                    ),
                                const SizedBox(height: Space.x24),
                              ],
                            ),
                          ),
                        ),
                        _composerBar(context, post),
                      ],
                    ),
    );
  }

  Widget _sortRow(BuildContext context) {
    final colors = context.colors;
    if (_comments.isEmpty) return const SizedBox.shrink();
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: Space.x12, vertical: Space.x8),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      child: Row(
        children: [
          Icon(Icons.sort, size: 16, color: colors.textMuted),
          const SizedBox(width: Space.x8),
          for (final sort in CommentSort.values)
            Padding(
              padding: const EdgeInsets.only(right: Space.x6),
              child: ChoiceChip(
                label: Text(sort.label, style: const TextStyle(fontSize: 12)),
                selected: _sort == sort,
                onSelected: (_) => _changeSort(sort),
                visualDensity: VisualDensity.compact,
                side: BorderSide(color: colors.border),
              ),
            ),
        ],
      ),
    );
  }

  Widget _composerBar(BuildContext context, Post post) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    // The server decides whether this viewer may reply, from the author's reply settings and the
    // relationship between the two accounts. The client renders its answer rather than guessing — and
    // says *why* the box is missing rather than just omitting it.
    if (!post.canReply) {
      return SafeArea(
        child: Container(
          width: double.infinity,
          padding: const EdgeInsets.all(Space.x16),
          decoration: BoxDecoration(
            color: colors.surfaceSunken,
            border: Border(top: BorderSide(color: colors.border)),
          ),
          child: Text(
            l10n.postRepliesOff,
            textAlign: TextAlign.center,
            style: TextStyle(color: colors.textMuted, fontSize: 13),
          ),
        ),
      );
    }

    return SafeArea(
      child: Container(
        decoration: BoxDecoration(
          color: colors.surface,
          border: Border(top: BorderSide(color: colors.border)),
        ),
        padding: const EdgeInsets.fromLTRB(Space.x12, Space.x8, Space.x8, Space.x8),
        child: Column(
          children: [
            if (_replyingTo != null)
              Padding(
                padding: const EdgeInsets.only(bottom: Space.x8),
                child: Row(
                  children: [
                    Icon(Icons.reply, size: 14, color: colors.textSubtle),
                    const SizedBox(width: Space.x6),
                    Expanded(
                      child: Text(
                        'Replying to ${_replyingTo!.authorTitle}',
                        style: TextStyle(color: colors.textMuted, fontSize: 12),
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    IconButton(
                      onPressed: () => setState(() => _replyingTo = null),
                      icon: const Icon(Icons.close),
                      iconSize: 16,
                      visualDensity: VisualDensity.compact,
                      tooltip: 'Cancel reply',
                    ),
                  ],
                ),
              ),
            Row(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Expanded(
                  child: TextField(
                    controller: _composer,
                    focusNode: _composerFocus,
                    minLines: 1,
                    maxLines: 5,
                    textCapitalization: TextCapitalization.sentences,
                    maxLength: NexoraScope.of(context).config.config.commentBodyMaxChars,
                    decoration: InputDecoration(
                      hintText: l10n.postAddComment,
                      counterText: '',
                      isDense: true,
                    ),
                  ),
                ),
                const SizedBox(width: Space.x8),
                IconButton(
                  onPressed: _sending ? null : _submitComment,
                  icon: _sending
                      ? const SizedBox(
                          width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                      : const Icon(Icons.send),
                  tooltip: l10n.actionSend,
                  color: colors.accent,
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// One comment and its replies.
class CommentTile extends StatefulWidget {
  const CommentTile({
    super.key,
    required this.comment,
    required this.onReply,
    required this.onChanged,
  });

  final Comment comment;
  final void Function(Comment comment) onReply;
  final Future<void> Function() onChanged;

  @override
  State<CommentTile> createState() => _CommentTileState();
}

class _CommentTileState extends State<CommentTile> {
  bool _expanded = false;

  Comment get _comment => widget.comment;

  Future<void> _toggleReaction() async {
    final services = NexoraScope.of(context);
    final previous = _comment.viewerReaction;
    final next = previous == null ? 'LIKE' : null;

    setState(() {
      _comment.viewerReaction = next;
      _comment.reactionCount = (_comment.reactionCount + (next == null ? -1 : 1)).clamp(0, 1 << 31);
    });

    try {
      if (next == null) {
        await services.reactions.unreact(targetType: 'COMMENT', targetId: _comment.id);
      } else {
        await services.reactions
            .react(targetType: 'COMMENT', targetId: _comment.id, reactionType: next);
      }
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _comment.viewerReaction = previous;
        _comment.reactionCount =
            (_comment.reactionCount + (next == null ? 1 : -1)).clamp(0, 1 << 31);
      });
      showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _openOverflow() async {
    final services = NexoraScope.of(context);
    final action = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (_comment.isOwn)
              ListTile(
                leading: const Icon(Icons.delete_outline),
                title: const Text('Delete'),
                onTap: () => Navigator.of(context).pop('delete'),
              ),
            if (_comment.canModerate && !_comment.isOwn) ...[
              ListTile(
                leading: const Icon(Icons.visibility_off_outlined),
                title: const Text('Hide this comment'),
                subtitle: const Text('Only its author will still see it.'),
                onTap: () => Navigator.of(context).pop('hide'),
              ),
              if (_comment.pendingReview)
                ListTile(
                  leading: const Icon(Icons.check_circle_outline),
                  title: const Text('Approve'),
                  onTap: () => Navigator.of(context).pop('approve'),
                ),
            ],
            if (!_comment.isOwn)
              ListTile(
                leading: const Icon(Icons.flag_outlined),
                title: const Text('Report'),
                onTap: () => Navigator.of(context).pop('report'),
              ),
          ],
        ),
      ),
    );
    if (action == null || !mounted) return;

    try {
      switch (action) {
        case 'delete':
          final ok = await confirmDestructive(
            context,
            title: 'Delete this comment?',
            message: 'This can\u2019t be undone.',
            confirmLabel: 'Delete',
          );
          if (!ok) return;
          await services.comments.delete(_comment.id);
        case 'hide':
          await services.comments.hide(_comment.id);
        case 'approve':
          await services.comments.approve(_comment.id);
        case 'report':
          await showReportSheet(
            context,
            targetType: 'COMMENT',
            targetId: _comment.id,
            subjectName: _comment.authorTitle,
            sourceSurface: 'POST_DETAIL',
            offerBlock: false,
          );
          return;
      }
      await widget.onChanged();
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    final replies = _comment.replies;
    final visibleReplies = _expanded ? replies : replies.take(2).toList();
    final reacted = _comment.viewerReaction != null;

    return Padding(
      // Indented by server-reported depth, capped so a deep thread does not squeeze text to one word per
      // line on a phone.
      padding: EdgeInsets.only(
        left: Space.x16 + (_comment.depth.clamp(0, 3) * Space.x20),
        right: Space.x8,
        top: Space.x12,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              GestureDetector(
                onTap: () => context.push('/u/${_comment.authorHandle}'),
                child: Avatar(label: _comment.authorTitle, seed: _comment.authorId, size: 30),
              ),
              const SizedBox(width: Space.x8),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            _comment.authorTitle,
                            style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13),
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        const SizedBox(width: Space.x6),
                        Text(
                          relativeTime(_comment.createdAt),
                          style: TextStyle(color: colors.textSubtle, fontSize: 11),
                        ),
                        if (_comment.pinned) ...[
                          const SizedBox(width: Space.x6),
                          Icon(Icons.push_pin, size: 11, color: colors.textSubtle),
                        ],
                      ],
                    ),
                    const SizedBox(height: 2),
                    Text(_comment.body, style: const TextStyle(fontSize: 14, height: 1.4)),
                    if (_comment.pendingReview)
                      Padding(
                        padding: const EdgeInsets.only(top: Space.x6),
                        child: Pill(
                          label: l10n.postCommentHeld,
                          color: colors.warning,
                          background: colors.warningSubtle,
                        ),
                      ),
                    Row(
                      children: [
                        ActionButton(
                          icon: reacted ? Icons.thumb_up_alt_rounded : Icons.thumb_up_alt_outlined,
                          label: _comment.reactionCount == 0 ? '' : '${_comment.reactionCount}',
                          active: reacted,
                          onTap: _toggleReaction,
                          semanticLabel: 'Like this comment',
                        ),
                        if (_comment.canReply)
                          ActionButton(
                            icon: Icons.reply,
                            label: l10n.actionReply,
                            onTap: () => widget.onReply(_comment),
                          ),
                      ],
                    ),
                  ],
                ),
              ),
              IconButton(
                onPressed: _openOverflow,
                icon: Icon(Icons.more_horiz, size: 16, color: colors.textMuted),
                visualDensity: VisualDensity.compact,
                tooltip: 'More options',
              ),
            ],
          ),
          for (final reply in visibleReplies)
            CommentTile(comment: reply, onReply: widget.onReply, onChanged: widget.onChanged),
          if (replies.length > 2 && !_expanded)
            Padding(
              padding: const EdgeInsets.only(left: Space.x40, top: Space.x4),
              child: TextButton(
                onPressed: () => setState(() => _expanded = true),
                style: TextButton.styleFrom(
                  visualDensity: VisualDensity.compact,
                  minimumSize: const Size(0, 36),
                ),
                child: Text('${l10n.postShowMoreReplies} (${replies.length - 2})'),
              ),
            ),
        ],
      ),
    );
  }
}
