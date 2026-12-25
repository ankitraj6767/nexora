import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/comment.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';
import '../home/post_detail_screen.dart' show CommentTile, commentSortLabel;

/// Opens a reel's comments over the player, as a draggable bottom sheet.
///
/// A reel's comments are its companion post's ([postId] — `ShortVideoView.postId`): the same endpoint, sort and
/// cursor as the post screen, and the same [CommentTile] rows, so a comment written here is the comment on the
/// post with the same holds, blocks and muted-word collapsing applied by the server. Nothing is a reel-specific
/// copy. [onCountChanged] reports comments added here so the overlay's count can follow.
Future<void> showReelCommentsSheet(
  BuildContext context, {
  required String postId,
  ValueChanged<int>? onCountChanged,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    showDragHandle: true,
    builder: (context) =>
        ReelCommentsSheet(postId: postId, onCountChanged: onCountChanged),
  );
}

class ReelCommentsSheet extends StatefulWidget {
  const ReelCommentsSheet({
    super.key,
    required this.postId,
    this.onCountChanged,
  });

  final String postId;
  final ValueChanged<int>? onCountChanged;

  @override
  State<ReelCommentsSheet> createState() => _ReelCommentsSheetState();
}

class _ReelCommentsSheetState extends State<ReelCommentsSheet> {
  final _composer = TextEditingController();
  final _focus = FocusNode();

  CommentSort _sort = CommentSort.relevant;
  List<Comment> _comments = const [];
  String? _nextCursor;
  bool _loading = true;
  bool _loadingMore = false;
  Object? _error;
  Object? _moreError;

  /// `PostView.canReply` — the server's answer to "may this viewer comment here". Null until the post is read.
  bool? _canComment;
  Comment? _replyTo;
  bool _sending = false;

  /// Bumped per first-page read, so a slow answer for one sort cannot land under another.
  int _seq = 0;
  late final Services _services;
  late final String? _owner;
  late final int _session;
  StreamSubscription<void>? _credentials;
  bool _retired = false;
  bool get _current =>
      mounted &&
      !_retired &&
      _owner != null &&
      _owner == _services.session.profileCacheOwner &&
      _session == _services.api.sessionGeneration;

  void _scopeChanged() {
    if (_retired || _current) return;
    _retired = true;
    if (mounted) setState(() {});
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _services.session.profileCacheOwner;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_scopeChanged);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _scopeChanged(),
    );
    _composer.addListener(() => setState(() {}));
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _loadFirst();
    });
  }

  @override
  void dispose() {
    _retired = true;
    _services.session.removeListener(_scopeChanged);
    _credentials?.cancel();
    _composer.dispose();
    _focus.dispose();
    super.dispose();
  }

  Future<void> _loadFirst() async {
    if (!mounted || !_current) return;
    final services = NexoraScope.of(context);
    final seq = ++_seq;
    setState(() {
      _loading = true;
      _loadingMore = false;
      _error = null;
      _moreError = null;
    });
    try {
      // Both in flight at once; the post is read once, for canReply, which a later page cannot change.
      final pageRead = services.comments.threadPage(widget.postId, sort: _sort);
      final postRead = _canComment == null
          ? services.posts.byId(widget.postId)
          : null;
      final page = await pageRead;
      final post = postRead == null ? null : await postRead;
      if (!mounted || !_current || seq != _seq) return;
      setState(() {
        _comments = List<Comment>.of(page.items);
        _nextCursor = page.nextCursor;
        if (post != null) _canComment = post.canReply;
        _loading = false;
      });
    } catch (error) {
      if (!mounted || !_current || seq != _seq) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _loadMore() async {
    if (!mounted || !_current) return;
    final cursor = _nextCursor;
    if (cursor == null || _loadingMore) return;
    final services = NexoraScope.of(context);
    final seq = _seq;
    setState(() {
      _loadingMore = true;
      _moreError = null;
    });
    try {
      final page = await services.comments.threadPage(
        widget.postId,
        sort: _sort,
        cursor: cursor,
      );
      if (!mounted || !_current || seq != _seq) return;
      final seen = _comments.map((comment) => comment.id).toSet();
      setState(() {
        _comments = [
          ..._comments,
          ...page.items.where((comment) => !seen.contains(comment.id)),
        ];
        _nextCursor = page.nextCursor;
        _loadingMore = false;
      });
    } catch (error) {
      if (!mounted || !_current || seq != _seq) return;
      setState(() {
        _moreError = error;
        _loadingMore = false;
      });
    }
  }

  void _changeSort(CommentSort sort) {
    if (!mounted || !_current) return;
    if (sort == _sort) return;
    setState(() => _sort = sort);
    _loadFirst();
  }

  void _startReply(Comment comment) {
    if (!mounted || !_current) return;
    setState(() => _replyTo = comment);
    _focus.requestFocus();
  }

  Future<void> _send() async {
    if (!mounted || !_current || _canComment != true) return;
    final text = _composer.text.trim();
    if (text.isEmpty || _sending) return;
    final services = NexoraScope.of(context);
    final l10n = L10n.of(context);
    setState(() => _sending = true);
    try {
      final created = await services.comments.create(
        widget.postId,
        body: text,
        parentCommentId: _replyTo?.id,
      );
      if (!mounted || !_current) return;
      _composer.clear();
      setState(() {
        _sending = false;
        _replyTo = null;
      });
      widget.onCountChanged?.call(1);
      // A held comment is created and labelled, never dropped: say so, and show it with its label.
      if (created.pendingReview) showMessage(context, l10n.postCommentHeld);
      if (created.parentCommentId == null) {
        setState(() => _comments = [created, ..._comments]);
      } else {
        // Replies nest under their root; the server's tree is the simplest way to put it in the right place.
        await _loadFirst();
      }
    } catch (error) {
      if (!mounted || !_current) return;
      // The words stay in the box: nothing a person wrote is cleared by a failure.
      setState(() => _sending = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!mounted || !_current) return const SizedBox.shrink();
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Padding(
      // Keeps the composer above the keyboard.
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.7,
        minChildSize: 0.4,
        maxChildSize: 0.95,
        builder: (context, scrollController) => Column(
          children: [
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: Space.x16),
              child: Row(
                children: [
                  Expanded(
                    child: Semantics(
                      header: true,
                      child: Text(
                        l10n.postCommentsTitle,
                        style: Theme.of(context).textTheme.titleMedium,
                      ),
                    ),
                  ),
                  TextButton(
                    onPressed: () {
                      if (!mounted || !_current) return;
                      Navigator.of(context).pop();
                      context.push('/p/${widget.postId}');
                    },
                    style: TextButton.styleFrom(
                      minimumSize: const Size(0, kTapTarget),
                    ),
                    child: Text(l10n.reelCommentsOpenPost),
                  ),
                ],
              ),
            ),
            SizedBox(
              height: kTapTarget,
              child: ListView(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(horizontal: Space.x16),
                children: [
                  for (final sort in CommentSort.values)
                    Padding(
                      padding: const EdgeInsetsDirectional.only(end: Space.x8),
                      child: ChoiceChip(
                        key: Key('reel-comments-sort-${sort.wire}'),
                        label: Text(commentSortLabel(l10n, sort)),
                        selected: sort == _sort,
                        onSelected: _loading ? null : (_) => _changeSort(sort),
                      ),
                    ),
                ],
              ),
            ),
            Divider(height: 1, color: colors.border),
            Expanded(child: _thread(context, scrollController)),
            Divider(height: 1, color: colors.border),
            _composerBar(context),
          ],
        ),
      ),
    );
  }

  Widget _thread(BuildContext context, ScrollController scrollController) {
    final l10n = L10n.of(context);
    if (_loading) {
      return Semantics(
        label: l10n.reelCommentsLoading,
        child: const SkeletonFeed(rows: 3),
      );
    }
    final error = _error;
    if (error != null) {
      return ListView(
        controller: scrollController,
        children: [ErrorStateView(error: error, onRetry: _loadFirst)],
      );
    }
    if (_comments.isEmpty) {
      return ListView(
        controller: scrollController,
        children: [
          EmptyStateView(
            icon: Icons.mode_comment_outlined,
            title: l10n.postNoComments,
            message: _canComment == true
                ? l10n.postFirstComment
                : l10n.postRepliesOff,
          ),
        ],
      );
    }
    return ListView.builder(
      key: const Key('reel-comments-list'),
      controller: scrollController,
      itemCount: _comments.length + 1,
      itemBuilder: (context, index) {
        if (index == _comments.length) {
          if (_nextCursor != null && !_loadingMore && _moreError == null) {
            return Padding(
              padding: const EdgeInsets.symmetric(vertical: Space.x12),
              child: Center(
                child: TextButton(
                  key: const Key('reel-comments-more'),
                  onPressed: _loadMore,
                  style: TextButton.styleFrom(
                    minimumSize: const Size(0, kTapTarget),
                  ),
                  child: Text(l10n.reelCommentsLoadMore),
                ),
              ),
            );
          }
          return PaginationFooter(
            isLoading: _loadingMore,
            error: _moreError,
            onRetry: _loadMore,
            hasMore: _nextCursor != null,
          );
        }
        final comment = _comments[index];
        return CommentTile(
          key: ValueKey(comment.id),
          comment: comment,
          onReply: _canComment == true ? _startReply : (_) {},
          onChanged: _loadFirst,
        );
      },
    );
  }

  Widget _composerBar(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    if (_canComment != true) {
      if (_canComment == null) return const SizedBox.shrink();
      return Padding(
        padding: const EdgeInsets.all(Space.x16),
        child: Text(
          l10n.postRepliesOff,
          style: TextStyle(color: colors.textMuted),
        ),
      );
    }
    final replyTo = _replyTo;
    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(
          Space.x16,
          Space.x8,
          Space.x8,
          Space.x8,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (replyTo != null)
              Row(
                children: [
                  Expanded(
                    child: Text(
                      l10n.commentReplyingTo(replyTo.authorTitle),
                      style: TextStyle(color: colors.textMuted, fontSize: 12),
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  IconButton(
                    onPressed: () => setState(() => _replyTo = null),
                    icon: const Icon(Icons.close, size: 18),
                    tooltip: l10n.commentCancelReply,
                  ),
                ],
              ),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    key: const Key('reel-comments-field'),
                    controller: _composer,
                    focusNode: _focus,
                    minLines: 1,
                    maxLines: 4,
                    maxLength: 2000,
                    textCapitalization: TextCapitalization.sentences,
                    decoration: InputDecoration(
                      hintText: l10n.postAddComment,
                      counterText: '',
                      isDense: true,
                    ),
                  ),
                ),
                IconButton(
                  key: const Key('reel-comments-send'),
                  onPressed: _sending || _composer.text.trim().isEmpty
                      ? null
                      : _send,
                  icon: _sending
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(Icons.send),
                  tooltip: l10n.actionSend,
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
