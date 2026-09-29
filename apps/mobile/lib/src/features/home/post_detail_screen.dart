import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/comment.dart';
import '../../models/post.dart';
import '../../services/outbox.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/emoji_picker.dart';
import '../../widgets/reaction_bar.dart';
import '../../widgets/states.dart';
import '../../widgets/translatable_text.dart';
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

  /// The post author's approval queue. Empty for anybody else, who is never asked for it.
  List<Comment> _held = const [];
  Object? _error;
  bool _loading = true;
  bool _sending = false;
  CommentSort _sort = CommentSort.relevant;

  /// Set when replying to a specific comment, so the composer knows its parent.
  Comment? _replyingTo;

  Outbox? _outbox;
  int _queuedComments = 0;

  @override
  void initState() {
    super.initState();
    _load();
    final outbox = NexoraScope.of(context).outbox;
    _outbox = outbox;
    _queuedComments = outbox.pendingCommentsFor(widget.postId).length;
    outbox.addListener(_onOutboxChanged);
  }

  /// A queued comment leaving the outbox means it was sent: the thread is reloaded so it appears with the
  /// server's labelling (held, or public) rather than as the local placeholder.
  void _onOutboxChanged() {
    final now = _outbox?.pendingCommentsFor(widget.postId).length ?? 0;
    final sent = now < _queuedComments;
    _queuedComments = now;
    if (!mounted) return;
    setState(() {});
    if (sent) _reloadComments();
  }

  @override
  void dispose() {
    _outbox?.removeListener(_onOutboxChanged);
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
      await _loadHeld();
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
    await _loadHeld();
  }

  /// The approval queue, for the post's author only: comments held by their own controls, by a restriction,
  /// or by their interaction limits. A failure leaves it empty rather than failing the thread.
  Future<void> _loadHeld() async {
    if (_post?.isOwn != true || !mounted) return;
    try {
      final held = await NexoraScope.of(context).comments.heldFor(widget.postId);
      if (mounted) setState(() => _held = held);
    } catch (_) {
      if (mounted) setState(() => _held = const []);
    }
  }

  /// The body of one comment collapsed by the viewer's muted words: the same page re-read with `showMuted`, so
  /// revealing one does not reveal every other muted comment on it. Null when it is no longer there.
  Future<String?> _revealMuted(Comment comment) async {
    final thread = await NexoraScope.of(context)
        .comments
        .forPost(widget.postId, sort: _sort, showMuted: true);
    for (final root in thread) {
      final found = root.find(comment.id);
      if (found != null && !found.bodyWithheld) return found.body;
    }
    return null;
  }

  Future<void> _changeSort(CommentSort sort) async {
    setState(() => _sort = sort);
    await _reloadComments();
  }

  /// The in-app emoji grid, inserted at the cursor. Focus goes back to the field so typing carries on.
  Future<void> _insertEmoji() async {
    final emoji = await showEmojiPicker(context);
    if (emoji == null || !mounted) return;
    insertAtCursor(_composer, emoji);
    _composerFocus.requestFocus();
  }

  Future<void> _submitComment() async {
    final body = _composer.text.trim();
    if (body.isEmpty || _sending) return;

    setState(() => _sending = true);
    final services = NexoraScope.of(context);
    final l10n = L10n.of(context);
    final parentId = _replyingTo?.id;
    try {
      final created = await services.comments.create(
        widget.postId,
        body: body,
        parentCommentId: parentId,
      );
      if (!mounted) return;
      _composer.clear();
      setState(() {
        _replyingTo = null;
        _sending = false;
        final post = _post;
        if (post != null) post.commentCount += 1;
      });
      // The length, never the text.
      services.analytics.record('comment_created', properties: {
        'postId': widget.postId,
        'commentId': created.id,
        'isReply': parentId != null,
        'bodyLength': body.runes.length,
        'heldForReview': created.pendingReview,
      });

      // Reloaded rather than appended locally. A held comment comes back labelled, and appending an
      // unlabelled copy would tell its author it is public when it is not.
      await _reloadComments();
      if (created.pendingReview && mounted) {
        showMessage(context, l10n.postCommentHeld);
      }
    } on ApiException catch (error) {
      if (!mounted) return;
      if (error.isNetwork) {
        // No connection: queued with an Idempotency-Key the server honours on this route, so the retry
        // after the connection returns cannot post it twice. The text leaves the box because it is safe.
        await services.outbox
            .enqueueComment(postId: widget.postId, body: body, parentCommentId: parentId);
        if (!mounted) return;
        _composer.clear();
        setState(() {
          _replyingTo = null;
          _sending = false;
        });
        showMessage(context, l10n.commentQueuedOffline);
        return;
      }
      setState(() => _sending = false);
      showMessage(context, describeError(error), isError: true);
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
                      title: l10n.postUnavailableTitle,
                      message: l10n.postUnavailableBody,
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
                                  onEdited: (updated) => setState(() => _post = updated),
                                ),
                                if (_held.isNotEmpty)
                                  HeldCommentsSection(comments: _held, onChanged: _reloadComments),
                                _sortRow(context),
                                for (final queued
                                    in NexoraScope.of(context).outbox.pendingCommentsFor(widget.postId))
                                  _QueuedCommentTile(entry: queued),
                                if (_comments.isEmpty)
                                  Padding(
                                    padding: const EdgeInsets.symmetric(vertical: Space.x40),
                                    child: EmptyStateView(
                                      title: l10n.postNoComments,
                                      message: post.canReply
                                          ? l10n.postFirstComment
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
                                      onRevealMuted: _revealMuted,
                                      postLanguage: post.language,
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
              padding: const EdgeInsetsDirectional.only(end: Space.x6),
              child: ChoiceChip(
                label: Text(commentSortLabel(L10n.of(context), sort), style: const TextStyle(fontSize: 12)),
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
        padding: const EdgeInsetsDirectional.fromSTEB(Space.x12, Space.x8, Space.x8, Space.x8),
        child: Column(
          children: [
            if (_replyingTo != null)
              Padding(
                padding: const EdgeInsetsDirectional.only(bottom: Space.x8),
                child: Row(
                  children: [
                    Icon(Icons.reply, size: 14, color: colors.textSubtle),
                    const SizedBox(width: Space.x6),
                    Expanded(
                      child: Text(
                        l10n.commentReplyingTo(_replyingTo!.authorTitle),
                        style: TextStyle(color: colors.textMuted, fontSize: 12),
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    IconButton(
                      onPressed: () => setState(() => _replyingTo = null),
                      icon: const Icon(Icons.close),
                      iconSize: 16,
                      visualDensity: VisualDensity.compact,
                      tooltip: l10n.commentCancelReply,
                    ),
                  ],
                ),
              ),
            Row(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                IconButton(
                  key: const Key('comment-emoji'),
                  onPressed: _insertEmoji,
                  icon: const Icon(Icons.emoji_emotions_outlined),
                  tooltip: l10n.emojiPickerOpen,
                ),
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
    this.onRevealMuted,
    this.postLanguage,
  });

  final Comment comment;

  /// The post's language tag. Comments carry none of their own, so "See translation" on a comment is offered by
  /// the conversation's language (the provider detects the comment's actual one). Null offers nothing.
  final String? postLanguage;
  final void Function(Comment comment) onReply;
  final Future<void> Function() onChanged;

  /// Fetches the body of a comment collapsed by the viewer's muted words; null when it is gone. Absent, a
  /// collapsed comment offers no Show control rather than one that cannot work.
  final Future<String?> Function(Comment comment)? onRevealMuted;

  @override
  State<CommentTile> createState() => _CommentTileState();
}

class _CommentTileState extends State<CommentTile> {
  bool _expanded = false;

  /// The body fetched with `showMuted`, once the viewer chose to see a collapsed comment.
  String? _revealed;
  bool _revealing = false;

  Comment get _comment => widget.comment;

  String get _body => _revealed ?? _comment.body;

  bool get _showCollapsedRow => _comment.bodyWithheld && _revealed == null;

  Future<void> _reveal() async {
    final reveal = widget.onRevealMuted;
    if (reveal == null || _revealing) return;
    final l10n = L10n.of(context);
    setState(() => _revealing = true);
    try {
      final body = await reveal(_comment);
      if (!mounted) return;
      setState(() {
        _revealing = false;
        _revealed = body;
      });
      if (body == null) showMessage(context, l10n.commentMutedRevealFailed, isError: true);
    } catch (error) {
      if (!mounted) return;
      setState(() => _revealing = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  /// "Hidden because of a muted word · Show". Nothing of the comment is drawn — not even its author, whose
  /// name can be the very thing muted — until the viewer asks.
  Widget _collapsedRow(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    return Row(
      key: Key('comment-collapsed-${_comment.id}'),
      children: [
        Icon(Icons.visibility_off_outlined, size: 16, color: colors.textSubtle),
        const SizedBox(width: Space.x8),
        Flexible(
          child: Text(
            l10n.commentMutedCollapsed,
            style: TextStyle(color: colors.textMuted, fontSize: 13),
          ),
        ),
        if (widget.onRevealMuted != null) ...[
          Text(' · ', style: TextStyle(color: colors.textSubtle, fontSize: 13)),
          TextButton(
            onPressed: _revealing ? null : _reveal,
            style: TextButton.styleFrom(
              visualDensity: VisualDensity.compact,
              minimumSize: const Size(0, 36),
              padding: const EdgeInsets.symmetric(horizontal: Space.x6),
            ),
            child: _revealing
                ? const SizedBox(
                    width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2))
                : Text(l10n.commentMutedShow),
          ),
        ],
      ],
    );
  }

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
    final l10n = L10n.of(context);
    final action = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (_comment.isOwn)
              ListTile(
                leading: const Icon(Icons.delete_outline),
                title: Text(l10n.actionDelete),
                onTap: () => Navigator.of(context).pop('delete'),
              ),
            // `canModerate` is the server's "you wrote the post" — the only person who may pin. Only a published
            // comment can be pinned (a held or hidden one is refused), but an unpin is always allowed.
            if (_comment.canModerate && (_comment.pinned || (_comment.state == 'PUBLISHED' && !_comment.pendingReview)))
              ListTile(
                leading: Icon(_comment.pinned ? Icons.push_pin_outlined : Icons.push_pin),
                title: Text(_comment.pinned ? l10n.commentUnpin : l10n.commentPin),
                subtitle: _comment.pinned ? null : Text(l10n.commentPinBody),
                onTap: () => Navigator.of(context).pop(_comment.pinned ? 'unpin' : 'pin'),
              ),
            if (_comment.canModerate && !_comment.isOwn) ...[
              ListTile(
                leading: const Icon(Icons.visibility_off_outlined),
                title: Text(l10n.commentHide),
                subtitle: Text(l10n.commentHideBody),
                onTap: () => Navigator.of(context).pop('hide'),
              ),
              if (_comment.pendingReview)
                ListTile(
                  leading: const Icon(Icons.check_circle_outline),
                  title: Text(l10n.commentApprove),
                  onTap: () => Navigator.of(context).pop('approve'),
                ),
            ],
            if (!_comment.isOwn)
              ListTile(
                leading: const Icon(Icons.flag_outlined),
                title: Text(l10n.actionReport),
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
            title: l10n.commentDeleteTitle,
            message: l10n.postDeleteBody,
            confirmLabel: l10n.actionDelete,
          );
          if (!ok) return;
          await services.comments.delete(_comment.id);
        case 'hide':
          await services.comments.hide(_comment.id);
        case 'approve':
          await services.comments.approve(_comment.id);
        case 'pin':
          await services.comments.pin(_comment.id, pinned: true);
          if (mounted) showMessage(context, l10n.commentPinned);
        case 'unpin':
          await services.comments.pin(_comment.id, pinned: false);
          if (mounted) showMessage(context, l10n.commentUnpinned);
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
      padding: EdgeInsetsDirectional.only(
        start: Space.x16 + (_comment.depth.clamp(0, 3) * Space.x20),
        end: Space.x8,
        top: Space.x12,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (_showCollapsedRow)
            _collapsedRow(context)
          else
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
                          Semantics(
                            label: l10n.commentPinnedByAuthor,
                            excludeSemantics: true,
                            child: Pill(
                              key: const Key('comment-pinned'),
                              label: l10n.commentPinnedBadge,
                              icon: Icons.push_pin,
                              color: colors.accentText,
                              background: colors.accentSubtle,
                            ),
                          ),
                        ],
                      ],
                    ),
                    const SizedBox(height: 2),
                    if (_comment.collapsed)
                      Padding(
                        padding: const EdgeInsetsDirectional.only(bottom: Space.x4),
                        child: Text(
                          l10n.commentMutedShown,
                          style: TextStyle(color: colors.textSubtle, fontSize: 11),
                        ),
                      ),
                    if (_body.trim().isEmpty)
                      Text(_body, style: const TextStyle(fontSize: 14, height: 1.4))
                    else
                      TranslatableText(
                        targetType: 'COMMENT',
                        targetId: _comment.id,
                        language: widget.postLanguage,
                        textStyle: const TextStyle(fontSize: 14, height: 1.4),
                        child: Text(_body, style: const TextStyle(fontSize: 14, height: 1.4)),
                      ),
                    if (_comment.pendingReview)
                      Padding(
                        padding: const EdgeInsetsDirectional.only(top: Space.x6),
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
                          semanticLabel: l10n.commentLike,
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
                tooltip: l10n.postMoreOptions,
              ),
            ],
          ),
          for (final reply in visibleReplies)
            CommentTile(
              comment: reply,
              onReply: widget.onReply,
              onChanged: widget.onChanged,
              onRevealMuted: widget.onRevealMuted,
              postLanguage: widget.postLanguage,
            ),
          if (replies.length > 2 && !_expanded)
            Padding(
              padding: const EdgeInsetsDirectional.only(start: Space.x40, top: Space.x4),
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

/// The sort's name in the reader's language. The enum's own label stays as the English fallback.
String commentSortLabel(L10n l10n, CommentSort sort) => switch (sort) {
      CommentSort.relevant => l10n.commentSortRelevant,
      CommentSort.newest => l10n.commentSortNewest,
      CommentSort.oldest => l10n.commentSortOldest,
      CommentSort.mostLiked => l10n.commentSortMostLiked,
    };

/// A comment written offline, shown in the thread as waiting rather than missing.
class _QueuedCommentTile extends StatelessWidget {
  const _QueuedCommentTile({required this.entry});

  final OutboxEntry entry;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Padding(
      padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x12, Space.x8, 0),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(Icons.schedule_send_outlined, size: 18, color: colors.textSubtle),
          const SizedBox(width: Space.x8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(entry.body, style: TextStyle(color: colors.textMuted, height: 1.4)),
                const SizedBox(height: Space.x4),
                Text(
                  l10n.commentWaitingToSend,
                  style: TextStyle(color: colors.textSubtle, fontSize: 12),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// The post author's approval queue — `GET /posts/{id}/comments/held`.
///
/// Everything held lands here, whatever held it: the author's own controls, a restricted commenter, or the
/// author's interaction limits. The server does not say which and this does not guess. The last two are silent
/// holds — the commenter sees their comment as published — so approving simply makes it public for everybody,
/// and keeping it hidden tells nobody anything.
class HeldCommentsSection extends StatefulWidget {
  const HeldCommentsSection({super.key, required this.comments, required this.onChanged});

  final List<Comment> comments;
  final Future<void> Function() onChanged;

  @override
  State<HeldCommentsSection> createState() => _HeldCommentsSectionState();
}

class _HeldCommentsSectionState extends State<HeldCommentsSection> {
  final _busy = <String>{};

  Future<void> _act(Comment comment, {required bool approve}) async {
    final services = NexoraScope.of(context);
    final l10n = L10n.of(context);
    setState(() => _busy.add(comment.id));
    try {
      if (approve) {
        await services.comments.approve(comment.id);
      } else {
        await services.comments.hide(comment.id);
      }
      if (!mounted) return;
      showMessage(context, approve ? l10n.commentHeldApproved : l10n.commentHeldKeptHidden);
      await widget.onChanged();
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _busy.remove(comment.id));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Container(
      key: const Key('held-comments'),
      margin: const EdgeInsets.fromLTRB(Space.x12, Space.x12, Space.x12, 0),
      padding: const EdgeInsets.all(Space.x12),
      decoration: BoxDecoration(
        color: colors.surfaceSunken,
        borderRadius: BorderRadius.circular(Radii.md),
        border: Border.all(color: colors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            l10n.commentHeldTitle(widget.comments.length),
            style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
          ),
          const SizedBox(height: Space.x4),
          Text(
            l10n.commentHeldLead,
            style: TextStyle(color: colors.textMuted, fontSize: 12, height: 1.4),
          ),
          for (final comment in widget.comments)
            Padding(
              padding: const EdgeInsets.only(top: Space.x12),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Avatar(label: comment.authorTitle, seed: comment.authorId, size: 28),
                  const SizedBox(width: Space.x8),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          '${comment.authorTitle} · ${relativeTime(comment.createdAt)}',
                          style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13),
                          overflow: TextOverflow.ellipsis,
                        ),
                        const SizedBox(height: 2),
                        Text(comment.body, style: const TextStyle(fontSize: 14, height: 1.4)),
                        const SizedBox(height: Space.x6),
                        if (_busy.contains(comment.id))
                          const SizedBox(
                              width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                        else
                          Wrap(
                            spacing: Space.x8,
                            children: [
                              OutlinedButton(
                                onPressed: () => _act(comment, approve: true),
                                style: OutlinedButton.styleFrom(minimumSize: const Size(0, 36)),
                                child: Text(l10n.commentApprove),
                              ),
                              TextButton(
                                onPressed: () => _act(comment, approve: false),
                                style: TextButton.styleFrom(minimumSize: const Size(0, 36)),
                                child: Text(l10n.commentHeldKeepHidden),
                              ),
                            ],
                          ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}
