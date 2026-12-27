import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/comment.dart';
import '../../models/cursor_page.dart';
import '../../models/post.dart';
import '../../services/outbox.dart';
import '../../services/comment_service.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';
import '../../widgets/comment_gif_composer.dart';
import '../home/post_detail_screen.dart'
    show CommentTile, QueuedCommentTile, commentSortLabel;

/// Opens a reel's comments over the player, as a draggable bottom sheet.
///
/// A reel's comments are its companion post's ([postId] — `ShortVideoView.postId`): the same endpoint, sort and
/// cursor as the post screen, and the same [CommentTile] rows, so a comment written here is the comment on the
/// post with the same holds, blocks and muted-word collapsing applied by the server. Nothing is a reel-specific
/// copy. [onCountChanged] reports only a fresh exact current total, never a local increment.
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
  final Map<String, String?> _commentPageCursors = {};

  void _rememberPage(
    List<Comment> roots,
    String? cursor, {
    bool reset = false,
  }) {
    if (reset) _commentPageCursors.clear();
    void index(Comment row) {
      _commentPageCursors.putIfAbsent(row.id, () => cursor);
      for (final reply in row.replies) {
        index(reply);
      }
    }

    for (final root in roots) {
      index(root);
    }
  }

  Future<Comment?> _revealMuted(Comment selected) =>
      _readSelectedComment(selected, showMuted: true);
  Future<Comment?> _readSelectedComment(
    Comment selected, {
    bool showMuted = false,
  }) async {
    if (!_current || !_commentPageCursors.containsKey(selected.id)) return null;
    final seq = _seq,
        id = widget.postId,
        sort = _sort,
        cursor = _commentPageCursors[selected.id];
    final page = await _services.comments.threadPage(
      id,
      sort: sort,
      cursor: cursor,
      showMuted: showMuted,
      fresh: true,
    );
    if (!_current || seq != _seq || widget.postId != id || _sort != sort) {
      return null;
    }
    for (final root in page.items) {
      final match = root.find(selected.id);
      if (match != null && !match.bodyWithheld) return match;
    }
    return null;
  }

  bool _loading = true;
  bool _loadingMore = false;
  Object? _error;
  Object? _moreError;

  /// `PostView.canReply` — the server's answer to "may this viewer comment here". Null until the post is read.
  bool? _canComment;
  Comment? _replyTo;
  bool _sending = false;
  CommentGif? _draftGif;
  int? _draftGifEpoch;
  bool _gifPending = false;

  void _clearGif() {
    _draftGif = null;
    _draftGifEpoch = null;
    _gifPending = false;
  }

  /// Bumped per first-page read, so a slow answer for one sort cannot land under another.
  int _seq = 0;
  late final Services _services;
  late final String? _owner;
  late final int _session;
  StreamSubscription<void>? _credentials;
  StreamSubscription<CommentQueueReceipt>? _commentReceipts;
  late final Outbox _outbox;
  bool _retired = false;
  bool get _current =>
      mounted &&
      !_retired &&
      _owner != null &&
      _services.api.hasSession &&
      _services.session.status == AuthStatus.signedIn &&
      _owner == _services.session.profileCacheOwner &&
      _session == _services.api.sessionGeneration;

  void _scopeChanged() {
    if (_retired || _current) return;
    _retired = true;
    _seq++;
    _composer.clear();
    _clearGif();
    _focus.unfocus();
    _comments = const [];
    _commentPageCursors.clear();
    _nextCursor = null;
    _replyTo = null;
    _canComment = null;
    if (mounted) setState(() {});
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _services.session.profileCacheOwner;
    _session = _services.api.sessionGeneration;
    _outbox = _services.outbox;
    _outbox.addListener(_outboxChanged);
    _commentReceipts = _outbox.commentReceipts.listen((receipt) {
      if (_current &&
          !_sending &&
          receipt.owner == _owner &&
          receipt.epoch == _services.api.credentialEpoch &&
          receipt.comment.postId == widget.postId) {
        unawaited(_reloadAfterReceipt());
      }
    });
    _services.session.addListener(_scopeChanged);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _scopeChanged(),
    );
    _composer.addListener(() {
      if (_current) setState(() {});
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _loadFirst();
    });
  }

  @override
  void didUpdateWidget(covariant ReelCommentsSheet oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.postId == widget.postId || !_current) return;
    _seq++;
    _composer.clear();
    _clearGif();
    _comments = const [];
    _commentPageCursors.clear();
    _nextCursor = null;
    _replyTo = null;
    _canComment = null;
    _sending = false;
    _loadFirst();
  }

  @override
  void dispose() {
    _retired = true;
    _services.session.removeListener(_scopeChanged);
    _credentials?.cancel();
    _commentReceipts?.cancel();
    _outbox.removeListener(_outboxChanged);
    _composer.dispose();
    _focus.dispose();
    super.dispose();
  }

  void _outboxChanged() {
    if (_current) setState(() {});
  }

  Future<void> _reloadAfterReceipt() async {
    if (!_current) return;
    final postId = widget.postId;
    final epoch = _services.api.credentialEpoch;
    await _loadFirst();
    if (!_current ||
        widget.postId != postId ||
        _services.api.credentialEpoch != epoch) {
      return;
    }
    final count = await _services.posts.readCommentCount(postId);
    if (_current &&
        widget.postId == postId &&
        _services.api.credentialEpoch == epoch &&
        count != null) {
      widget.onCountChanged?.call(count);
    }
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
      final id = widget.postId;
      final results = await Future.wait([
        services.comments.threadPage(id, sort: _sort),
        services.posts.byId(id),
      ]);
      if (!mounted || !_current || seq != _seq || widget.postId != id) return;
      final page = results[0] as CursorPage<Comment>;
      final post = results[1] as Post;
      if (post.id != id) throw StateError('Unexpected companion post receipt');
      setState(() {
        _comments = List<Comment>.of(page.items);
        _rememberPage(page.items, null, reset: true);
        _nextCursor = page.nextCursor;
        _canComment = post.canReply;
        if (!post.canReply) _clearGif();
        _loading = false;
      });
    } catch (error) {
      if (!mounted || !_current || seq != _seq) return;
      setState(() {
        _error = error;
        _canComment = null;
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
      final added = page.items
          .where((comment) => seen.add(comment.id))
          .toList(growable: false);
      setState(() {
        _comments = [..._comments, ...added];
        _rememberPage(added, cursor);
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
    if (!mounted || !_current || _sending || !comment.canReply) return;
    setState(() {
      if (_replyTo?.id != comment.id) _clearGif();
      _replyTo = comment;
    });
    _focus.requestFocus();
  }

  Future<void> _send() async {
    if (!_current ||
        _canComment != true ||
        _loading ||
        _sending ||
        _gifPending) {
      return;
    }
    final text = _composer.text.trim();
    final gifId = _draftGif?.id;
    if (text.isEmpty && gifId == null) return;
    if (gifId != null && _draftGifEpoch != _services.api.credentialEpoch) {
      setState(_clearGif);
      showMessage(
        context,
        L10n.of(context).commentGifWriteUnavailable,
        isError: true,
      );
      return;
    }
    final postId = widget.postId;
    final parentId = _replyTo?.id;
    final epoch = _services.api.credentialEpoch;
    final l10n = L10n.of(context);
    bool current() =>
        _current &&
        widget.postId == postId &&
        _services.api.credentialEpoch == epoch;
    final offlineBeforeDispatch =
        _services.network.deviceOffline || !_services.session.isValidated;
    if (gifId != null && offlineBeforeDispatch) {
      showMessage(context, l10n.commentGifOnlineOnly, isError: true);
      return;
    }
    OutboxEntry? review;
    setState(() => _sending = true);
    void clearCompose() {
      if (_composer.text.trim() == text &&
          _replyTo?.id == parentId &&
          _draftGif?.id == gifId) {
        _composer.clear();
        setState(() {
          _replyTo = null;
          _clearGif();
        });
      }
    }

    try {
      if (offlineBeforeDispatch) {
        await _outbox.enqueueComment(
          postId: postId,
          body: text,
          parentCommentId: parentId,
          expectedOwner: _owner!,
        );
        if (!mounted || !current()) return;
        clearCompose();
        showMessage(context, l10n.commentQueuedOffline);
        return;
      }
      review = await _outbox.rememberCommentForReview(
        postId: postId,
        body: text,
        parentCommentId: parentId,
        expectedOwner: _owner!,
        gifMediaId: gifId,
      );
      if (!current() || !_outbox.mayDispatchComment(review)) return;
      final created = await _services.comments.createExact(
        postId,
        body: text,
        parentCommentId: parentId,
        owner: _owner,
        idempotencyKey: review.key,
        gifMediaId: gifId,
      );
      if (!current()) return;
      if (!await _outbox.completeComment(review, created)) {
        throw StateError('Comment receipt not current');
      }
      if (!mounted || !current()) return;
      clearCompose();
      _services.analytics.record(
        'comment_created',
        properties: {
          'postId': postId,
          'commentId': created.id,
          'isReply': parentId != null,
          'bodyLength': text.runes.length,
          'heldForReview': created.pendingReview,
        },
      );
      await _reloadAfterReceipt();
      if (created.pendingReview && mounted && current()) {
        showMessage(context, l10n.postCommentHeld);
      }
    } catch (error) {
      if (!current()) return;
      final preflight = error is CommentGifPreflightUnavailable;
      final refused = preflight || reactionDefiniteRefusal(error);
      if (review != null) {
        if (refused) {
          try {
            await _outbox.refuseComment(review);
          } catch (_) {}
        } else {
          await _outbox.retainCommentFailure(review, error);
        }
      }
      if (!mounted || !current()) return;
      if (review != null && !refused) clearCompose();
      showMessage(
        context,
        preflight
            ? l10n.commentGifWriteUnavailable
            : refused
            ? describeError(error)
            : l10n.commentCreateUnconfirmed,
        isError: true,
      );
    } finally {
      if (review != null) _outbox.finishCommentAttempt(review);
      if (mounted && _current) setState(() => _sending = false);
    }
  }

  Future<void> _discardReview(OutboxEntry entry) async {
    if (!_current ||
        !_outbox.reviewedCommentsFor(widget.postId).contains(entry)) {
      return;
    }
    final l10n = L10n.of(context);
    final epoch = _services.api.credentialEpoch;
    final confirmed = await confirmDestructive(
      context,
      title: l10n.commentDiscardReviewTitle,
      message: l10n.commentDiscardReviewBody,
      confirmLabel: l10n.composerDiscard,
    );
    if (!confirmed || !_current || _services.api.credentialEpoch != epoch) {
      return;
    }
    try {
      await _outbox.discardReviewedComment(entry);
    } catch (error) {
      if (mounted && _current) {
        showMessage(context, describeError(error), isError: true);
      }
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
    final queued = [
      for (final entry in _outbox.pendingCommentsFor(widget.postId))
        QueuedCommentTile(entry: entry),
      for (final entry in _outbox.reviewedCommentsFor(widget.postId))
        QueuedCommentTile(
          entry: entry,
          reviewed: true,
          onDiscard: () => _discardReview(entry),
        ),
    ];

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
        children: [
          ...queued,
          ErrorStateView(error: error, onRetry: _loadFirst),
        ],
      );
    }
    if (_comments.isEmpty && queued.isEmpty && _nextCursor == null) {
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
      itemCount: queued.length + _comments.length + 1,
      itemBuilder: (context, index) {
        if (index < queued.length) return queued[index];
        final commentIndex = index - queued.length;
        if (commentIndex == _comments.length) {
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
        final comment = _comments[commentIndex];
        return CommentTile(
          key: ValueKey(comment.id),
          comment: comment,
          onReply: _canComment == true ? _startReply : (_) {},
          onChanged: _loadFirst,
          onRevealMutedComment: _revealMuted,
          onReadCurrentComment: _readSelectedComment,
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
    final selectedPost = widget.postId, selectedParent = replyTo?.id;
    bool gifScope() =>
        _current &&
        widget.postId == selectedPost &&
        _canComment == true &&
        _replyTo?.id == selectedParent;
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
                    onPressed: _sending
                        ? null
                        : () => setState(() {
                            _replyTo = null;
                            _clearGif();
                          }),
                    icon: const Icon(Icons.close, size: 18),
                    tooltip: l10n.commentCancelReply,
                  ),
                ],
              ),
            CommentGifComposer(
              key: ValueKey('reel-gif-$selectedPost-${selectedParent ?? ""}'),
              scopeCurrent: gifScope,
              selected: _draftGif,
              sending: _sending || _loading,
              onSelected: (gif) {
                if (gifScope()) {
                  setState(() {
                    _draftGif = gif;
                    _draftGifEpoch = gif == null
                        ? null
                        : _services.api.credentialEpoch;
                  });
                }
              },
              onPending: (pending) {
                if (gifScope()) setState(() => _gifPending = pending);
              },
            ),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    key: const Key('reel-comments-field'),
                    controller: _composer,
                    enabled: !_sending,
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
                  onPressed:
                      _sending ||
                          _loading ||
                          _gifPending ||
                          (_composer.text.trim().isEmpty && _draftGif == null)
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
