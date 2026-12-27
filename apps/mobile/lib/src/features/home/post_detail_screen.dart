import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/comment.dart';
import '../../models/cursor_page.dart';
import '../../models/post.dart';
import '../../services/outbox.dart';
import '../../services/comment_service.dart';
import '../../services/reaction_intent.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/comment_gif_view.dart';
import '../../widgets/comment_gif_composer.dart';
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
  String? _nextCursor;
  bool _loadingMore = false;
  Object? _moreError;
  Object? _threadError;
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

  /// The post author's approval queue. Empty for anybody else, who is never asked for it.
  List<Comment> _held = const [];
  Object? _error;
  bool _loading = true;
  bool _sending = false;
  CommentGif? _draftGif;
  int? _draftGifEpoch;
  bool _gifPending = false;

  void _clearGif() {
    _draftGif = null;
    _draftGifEpoch = null;
    _gifPending = false;
  }

  CommentSort _sort = CommentSort.relevant;

  /// Set when replying to a specific comment, so the composer knows its parent.
  Comment? _replyingTo;

  late final Services _services;
  late final Outbox _outbox;
  late final String? _owner;
  late final int _sessionGeneration;
  final _retired = ValueNotifier(false);
  StreamSubscription<void>? _credentials;
  StreamSubscription<CommentQueueReceipt>? _commentReceipts;
  int _readGeneration = 0;

  bool get _current =>
      mounted &&
      !_retired.value &&
      _owner != null &&
      _services.api.hasSession &&
      _services.api.sessionGeneration == _sessionGeneration &&
      _services.session.status == AuthStatus.signedIn &&
      _services.session.profileCacheOwner == _owner;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _outbox = _services.outbox;
    _owner = _services.session.profileCacheOwner;
    _sessionGeneration = _services.api.sessionGeneration;
    _outbox.addListener(_onOutboxChanged);
    _services.session.addListener(_syncScope);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _syncScope(),
    );
    _commentReceipts = _outbox.commentReceipts.listen((receipt) {
      if (_current &&
          !_loading &&
          _post != null &&
          !_sending &&
          receipt.owner == _owner &&
          receipt.epoch == _services.api.credentialEpoch &&
          receipt.comment.postId == widget.postId) {
        unawaited(_reloadComments());
      }
    });
    _load();
  }

  @override
  void didUpdateWidget(covariant PostDetailScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.postId == widget.postId || !_current) return;
    _readGeneration++;
    _composer.clear();
    _clearGif();
    _post = null;
    _comments = const [];
    _nextCursor = null;
    _loadingMore = false;
    _moreError = null;
    _threadError = null;
    _commentPageCursors.clear();
    _held = const [];
    _replyingTo = null;
    _sending = false;
    _load();
  }

  void _syncScope() {
    if (!mounted || _retired.value || _current) return;
    _retired.value = true;
    _readGeneration++;
    _composer.clear();
    _clearGif();
    _composerFocus.unfocus();
    setState(() {
      _post = null;
      _comments = const [];
      _nextCursor = null;
      _loadingMore = false;
      _moreError = null;
      _threadError = null;
      _commentPageCursors.clear();
      _held = const [];
      _replyingTo = null;
      _error = null;
      _loading = false;
      _sending = false;
    });
  }

  void _onOutboxChanged() {
    if (_current) setState(() {});
  }

  @override
  void dispose() {
    _outbox.removeListener(_onOutboxChanged);
    _services.session.removeListener(_syncScope);
    _credentials?.cancel();
    _commentReceipts?.cancel();
    _retired.dispose();
    _composer.dispose();
    _composerFocus.dispose();
    _scrollController.dispose();
    super.dispose();
  }

  bool _readCurrent(int generation, String id, CommentSort sort) =>
      _current &&
      _readGeneration == generation &&
      widget.postId == id &&
      _sort == sort;

  Future<void> _load() async {
    if (!_current) {
      _syncScope();
      return;
    }
    final generation = ++_readGeneration;
    final id = widget.postId;
    final sort = _sort;
    setState(() {
      _loading = true;
      _error = null;
      _loadingMore = false;
      _moreError = null;
      _threadError = null;
    });
    try {
      final results = await Future.wait([
        _services.posts.byId(id),
        _services.comments.threadPage(id, sort: sort),
      ]);
      if (!_readCurrent(generation, id, sort)) return;
      final post = results[0] as Post;
      if (post.id != id) throw StateError('Unexpected post receipt');
      setState(() {
        _post = post;
        if (!post.canReply) _clearGif();
        final page = results[1] as CursorPage<Comment>;
        _comments = page.items;
        _nextCursor = page.nextCursor;
        _loadingMore = false;
        _moreError = null;
        _threadError = null;
        _rememberPage(page.items, null, reset: true);
        _loading = false;
      });
      _services.analytics.record('post_opened', properties: {'postId': id});
      await _loadHeld(generation, id, sort);
    } catch (error) {
      if (!_readCurrent(generation, id, sort)) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _reloadComments() async {
    if (!_current) return;
    final generation = ++_readGeneration;
    final id = widget.postId;
    final sort = _sort;
    setState(() {
      _loadingMore = false;
      _moreError = null;
    });
    try {
      final results = await Future.wait([
        _services.comments.threadPage(id, sort: sort),
        _services.posts.readCommentCount(id),
      ]);
      if (!_readCurrent(generation, id, sort)) return;
      final count = results[1] as int?;
      setState(() {
        final page = results[0] as CursorPage<Comment>;
        _comments = page.items;
        _nextCursor = page.nextCursor;
        _loadingMore = false;
        _moreError = null;
        _threadError = null;
        _rememberPage(page.items, null, reset: true);
        if (count != null && _post?.id == id) _post!.commentCount = count;
        _loading = false;
      });
    } catch (error) {
      if (mounted && _readCurrent(generation, id, sort)) {
        setState(() {
          _loading = false;
          if (_comments.isEmpty) _threadError = error;
        });
        showMessage(context, describeError(error), isError: true);
      }
    }
    await _loadHeld(generation, id, sort);
  }

  Future<void> _loadMore() async {
    final cursor = _nextCursor;
    if (!_current || _loading || _loadingMore || cursor == null) return;
    final generation = _readGeneration, id = widget.postId, sort = _sort;
    setState(() {
      _loadingMore = true;
      _moreError = null;
    });
    try {
      final page = await _services.comments.threadPage(
        id,
        sort: sort,
        cursor: cursor,
      );
      if (!_readCurrent(generation, id, sort) || _nextCursor != cursor) return;
      final seen = _comments.map((row) => row.id).toSet();
      final added = page.items
          .where((row) => seen.add(row.id))
          .toList(growable: false);
      setState(() {
        _comments = [..._comments, ...added];
        _nextCursor = page.nextCursor;
        _loadingMore = false;
        _rememberPage(added, cursor);
      });
    } catch (error) {
      if (!_readCurrent(generation, id, sort) || _nextCursor != cursor) return;
      setState(() {
        _loadingMore = false;
        _moreError = error;
      });
    }
  }

  Future<void> _loadHeld(int generation, String id, CommentSort sort) async {
    if (!_readCurrent(generation, id, sort) || _post?.isOwn != true) return;
    try {
      final held = await _services.comments.heldFor(id);
      if (_readCurrent(generation, id, sort)) setState(() => _held = held);
    } catch (_) {
      // Preserve the last same-owner known list rather than fabricating empty.
    }
  }

  /// The body of one comment collapsed by the viewer's muted words: the same page re-read with `showMuted`, so
  /// revealing one does not reveal every other muted comment on it. Null when it is no longer there.
  Future<Comment?> _revealMuted(Comment comment) =>
      _readSelectedComment(comment, showMuted: true);

  Future<Comment?> _readSelectedComment(
    Comment comment, {
    bool showMuted = false,
  }) async {
    if (!_current) return null;
    final generation = _readGeneration, id = widget.postId, sort = _sort;
    if (!_commentPageCursors.containsKey(comment.id)) return null;
    final cursor = _commentPageCursors[comment.id];
    final page = await _services.comments.threadPage(
      id,
      sort: sort,
      cursor: cursor,
      showMuted: showMuted,
      fresh: true,
    );
    if (!_readCurrent(generation, id, sort)) return null;
    for (final root in page.items) {
      final found = root.find(comment.id);
      if (found != null && !found.bodyWithheld) return found;
    }
    return null;
  }

  Future<void> _changeSort(CommentSort sort) async {
    if (!_current || sort == _sort) return;
    setState(() {
      _sort = sort;
      _comments = const [];
      _nextCursor = null;
      _commentPageCursors.clear();
      _loading = true;
      _loadingMore = false;
      _moreError = null;
      _threadError = null;
    });
    await _reloadComments();
  }

  Future<void> _insertEmoji() async {
    if (!_current || _sending) return;
    final emoji = await showEmojiPicker(context);
    if (emoji == null || !_current || _sending) return;
    insertAtCursor(_composer, emoji);
    _composerFocus.requestFocus();
  }

  Future<void> _submitComment() async {
    final body = _composer.text.trim();
    final gifId = _draftGif?.id;
    if (!_current ||
        (body.isEmpty && gifId == null) ||
        _sending ||
        _gifPending ||
        _post?.canReply != true) {
      return;
    }
    if (gifId != null && _draftGifEpoch != _services.api.credentialEpoch) {
      setState(_clearGif);
      showMessage(
        context,
        L10n.of(context).commentGifWriteUnavailable,
        isError: true,
      );
      return;
    }
    final id = widget.postId;
    final epoch = _services.api.credentialEpoch;
    final parentId = _replyingTo?.id;
    final l10n = L10n.of(context);
    bool current() =>
        _current &&
        widget.postId == id &&
        _services.api.credentialEpoch == epoch;
    final offlineBeforeDispatch =
        _services.network.deviceOffline || !_services.session.isValidated;
    if (gifId != null && offlineBeforeDispatch) {
      showMessage(context, l10n.commentGifOnlineOnly, isError: true);
      return;
    }
    OutboxEntry? review;
    setState(() => _sending = true);
    void clearOwnCompose() {
      if (_composer.text.trim() == body &&
          _replyingTo?.id == parentId &&
          _draftGif?.id == gifId) {
        _composer.clear();
        setState(() {
          _replyingTo = null;
          _clearGif();
        });
      }
    }

    try {
      if (offlineBeforeDispatch) {
        await _outbox.enqueueComment(
          postId: id,
          body: body,
          parentCommentId: parentId,
          expectedOwner: _owner!,
        );
        if (!mounted || !current()) return;
        clearOwnCompose();
        showMessage(context, l10n.commentQueuedOffline);
        return;
      }
      review = await _outbox.rememberCommentForReview(
        postId: id,
        body: body,
        parentCommentId: parentId,
        expectedOwner: _owner!,
        gifMediaId: gifId,
      );
      if (!current() || !_outbox.mayDispatchComment(review)) return;
      final created = await _services.comments.createExact(
        id,
        body: body,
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
      clearOwnCompose();
      _services.analytics.record(
        'comment_created',
        properties: {
          'postId': id,
          'commentId': created.id,
          'isReply': parentId != null,
          'bodyLength': body.runes.length,
          'heldForReview': created.pendingReview,
        },
      );
      await _reloadComments();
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
      if (review != null && !refused) clearOwnCompose();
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

  Future<void> _discardReviewed(OutboxEntry entry) async {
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

  void _startReply(Comment comment) {
    if (!_current || _sending || !comment.canReply) return;
    setState(() {
      if (_replyingTo?.id != comment.id) _clearGif();
      _replyingTo = comment;
    });
    _composerFocus.requestFocus();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final post = _post;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.postCommentsTitle)),
      body: !_current
          ? EmptyStateView(
              title: l10n.deleteAccountScreenSessionChanged,
              message: l10n.postUnavailableBody,
              icon: Icons.lock_outline,
            )
          : _loading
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
                          privateScopeCurrent: () => _current,
                          privateScopeRetired: _retired,
                          onChanged: () => setState(() {}),
                          onRemoved: () {
                            if (context.canPop()) context.pop();
                          },
                          onEdited: (updated) =>
                              setState(() => _post = updated),
                        ),
                        if (_held.isNotEmpty)
                          HeldCommentsSection(
                            comments: _held,
                            onChanged: _reloadComments,
                          ),
                        _sortRow(context),
                        for (final queued in _outbox.pendingCommentsFor(
                          widget.postId,
                        ))
                          QueuedCommentTile(entry: queued),
                        for (final reviewed in _outbox.reviewedCommentsFor(
                          widget.postId,
                        ))
                          QueuedCommentTile(
                            entry: reviewed,
                            reviewed: true,
                            onDiscard: () => _discardReviewed(reviewed),
                          ),
                        if (_threadError != null && _comments.isEmpty)
                          ErrorStateView(
                            error: _threadError!,
                            onRetry: _reloadComments,
                          )
                        else if (_comments.isEmpty && _nextCursor == null)
                          Padding(
                            padding: const EdgeInsets.symmetric(
                              vertical: Space.x40,
                            ),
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
                              onRevealMutedComment: _revealMuted,
                              onReadCurrentComment: _readSelectedComment,
                              postLanguage: post.language,
                            ),
                        if (_nextCursor != null)
                          if (_loadingMore || _moreError != null)
                            PaginationFooter(
                              isLoading: _loadingMore,
                              error: _moreError,
                              onRetry: _loadMore,
                              hasMore: true,
                            )
                          else
                            Center(
                              child: TextButton(
                                key: const Key('post-comments-more'),
                                onPressed: _loadMore,
                                child: Text(l10n.reelCommentsLoadMore),
                              ),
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
    if (_comments.isEmpty && _nextCursor == null && _threadError == null) {
      return const SizedBox.shrink();
    }
    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: Space.x12,
        vertical: Space.x8,
      ),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: [
            Icon(Icons.sort, size: 16, color: colors.textMuted),
            const SizedBox(width: Space.x8),
            for (final sort in CommentSort.values)
              Padding(
                padding: const EdgeInsetsDirectional.only(end: Space.x6),
                child: ChoiceChip(
                  label: Text(
                    commentSortLabel(L10n.of(context), sort),
                    style: const TextStyle(fontSize: 12),
                  ),
                  selected: _sort == sort,
                  onSelected: (_) => _changeSort(sort),
                  visualDensity: VisualDensity.compact,
                  side: BorderSide(color: colors.border),
                ),
              ),
          ],
        ),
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

    final selectedParent = _replyingTo?.id;
    bool gifScope() =>
        _current &&
        widget.postId == post.id &&
        _post?.canReply == true &&
        _replyingTo?.id == selectedParent;
    return SafeArea(
      child: Container(
        decoration: BoxDecoration(
          color: colors.surface,
          border: Border(top: BorderSide(color: colors.border)),
        ),
        padding: const EdgeInsetsDirectional.fromSTEB(
          Space.x12,
          Space.x8,
          Space.x8,
          Space.x8,
        ),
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
                      onPressed: _sending
                          ? null
                          : () => setState(() {
                              _replyingTo = null;
                              _clearGif();
                            }),
                      icon: const Icon(Icons.close),
                      iconSize: 16,
                      visualDensity: VisualDensity.compact,
                      tooltip: l10n.commentCancelReply,
                    ),
                  ],
                ),
              ),
            CommentGifComposer(
              key: ValueKey('post-gif-${post.id}-${selectedParent ?? ""}'),
              scopeCurrent: gifScope,
              selected: _draftGif,
              sending: _sending,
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
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                IconButton(
                  key: const Key('comment-emoji'),
                  onPressed: _sending ? null : _insertEmoji,
                  icon: const Icon(Icons.emoji_emotions_outlined),
                  tooltip: l10n.emojiPickerOpen,
                ),
                Expanded(
                  child: TextField(
                    controller: _composer,
                    enabled: !_sending,
                    focusNode: _composerFocus,
                    minLines: 1,
                    maxLines: 5,
                    textCapitalization: TextCapitalization.sentences,
                    maxLength: NexoraScope.of(
                      context,
                    ).config.config.commentBodyMaxChars,
                    decoration: InputDecoration(
                      hintText: l10n.postAddComment,
                      counterText: '',
                      isDense: true,
                    ),
                  ),
                ),
                const SizedBox(width: Space.x8),
                IconButton(
                  onPressed: _sending || _gifPending ? null : _submitComment,
                  icon: _sending
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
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
    this.onRevealMutedComment,
    this.onReadCurrentComment,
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

  /// Current explicitly revealed projection (including authorized GIF).
  final Future<Comment?> Function(Comment comment)? onRevealMutedComment;
  final Future<Comment?> Function(Comment comment)? onReadCurrentComment;

  @override
  State<CommentTile> createState() => _CommentTileState();
}

class _CommentTileState extends State<CommentTile> {
  bool _expanded = false;
  bool _reactionBusy = false;
  late final Services _reactionServices;
  late final String? _reactionOwner;
  late final int _reactionSession;
  StreamSubscription<ReactionQueueReceipt>? _reactionReceipts;
  StreamSubscription<void>? _moderationCredentials;
  ValueNotifier<bool>? _activeMenuRetired;
  int _revealGeneration = 0;
  late int _gifEpoch;
  Comment? _revealedComment;
  bool _moderationBusy = false;
  bool _moderationReview = false;
  String? _editReviewText;
  Comment? _editedComment;

  bool get _reactionScope =>
      mounted &&
      _reactionOwner != null &&
      _reactionServices.api.hasSession &&
      _reactionServices.session.status == AuthStatus.signedIn &&
      _reactionServices.session.profileCacheOwner == _reactionOwner &&
      _reactionServices.api.sessionGeneration == _reactionSession;

  @override
  void initState() {
    super.initState();
    _reactionServices = NexoraScope.of(context);
    _reactionOwner = _reactionServices.session.profileCacheOwner;
    _reactionSession = _reactionServices.api.sessionGeneration;
    _gifEpoch = _reactionServices.api.credentialEpoch;
    _reactionServices.session.addListener(_viewerChanged);
    _moderationCredentials = _reactionServices.api.credentialEpochChanges
        .listen((_) => _viewerChanged(force: true));
    _reactionReceipts = _reactionServices.outbox.reactionReceipts.listen((
      receipt,
    ) {
      if (!_reactionScope ||
          _reactionBusy ||
          receipt.owner != _reactionOwner ||
          receipt.epoch != _reactionServices.api.credentialEpoch ||
          receipt.targetType != 'COMMENT' ||
          receipt.targetId != _comment.id) {
        return;
      }
      setState(() {
        _comment.viewerReaction = receipt.summary.viewerReaction;
        _comment.reactionCount = receipt.summary.total;
      });
    });
  }

  void _retireModerationMenu() {
    final signal = _activeMenuRetired;
    if (signal == null || signal.value) return;
    // A replacement comment may arrive during the parent build; the exact
    // action scope already rejects it. Retire the overlay after that frame.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (identical(_activeMenuRetired, signal) && !signal.value) {
        signal.value = true;
      }
    });
  }

  void _viewerChanged({bool force = false}) {
    if (!mounted || (!force && _reactionScope)) return;
    _revealGeneration++;
    _retireModerationMenu();
    setState(() {
      _revealed = null;
      _revealedComment = null;
      _editReviewText = null;
      _editedComment = null;
      _revealing = false;
    });
  }

  @override
  void didUpdateWidget(covariant CommentTile oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.comment, widget.comment)) {
      _revealGeneration++;
      _retireModerationMenu();
      _revealed = null;
      _revealedComment = null;
      _revealing = false;
      final sameOwnEditReview =
          _editReviewText != null &&
          oldWidget.comment.id == widget.comment.id &&
          oldWidget.comment.postId == widget.comment.postId &&
          widget.comment.isOwn &&
          widget.comment.authorId == _reactionOwner;
      if (!sameOwnEditReview) {
        _moderationReview = false;
        _editReviewText = null;
      }
      _editedComment = null;
      _gifEpoch = _reactionServices.api.credentialEpoch;
    }
  }

  @override
  void dispose() {
    _reactionReceipts?.cancel();
    _moderationCredentials?.cancel();
    _reactionServices.session.removeListener(_viewerChanged);
    _retireModerationMenu();
    super.dispose();
  }

  /// The body fetched with `showMuted`, once the viewer chose to see a collapsed comment.
  String? _revealed;
  bool _revealing = false;

  Comment get _comment => _editedComment ?? widget.comment;

  String get _body => _revealed ?? _comment.body;

  bool get _showCollapsedRow => _comment.bodyWithheld && _revealed == null;

  Future<void> _reveal() async {
    final reveal = widget.onRevealMuted;
    final revealComment = widget.onRevealMutedComment;
    if (!_reactionScope ||
        !_reactionServices.session.isValidated ||
        (reveal == null && revealComment == null) ||
        _revealing) {
      return;
    }
    final selected = _comment;
    final epoch = _reactionServices.api.credentialEpoch;
    final generation = ++_revealGeneration;
    bool current() =>
        _reactionScope &&
        _reactionServices.session.isValidated &&
        identical(_comment, selected) &&
        _reactionServices.api.credentialEpoch == epoch &&
        generation == _revealGeneration;
    final l10n = L10n.of(context);
    setState(() => _revealing = true);
    try {
      final fresh = revealComment == null
          ? null
          : await revealComment(selected);
      final same =
          fresh != null &&
          fresh.id == selected.id &&
          fresh.postId == selected.postId &&
          fresh.authorId == selected.authorId &&
          !fresh.bodyWithheld &&
          fresh.state == selected.state;
      final body = revealComment == null
          ? await reveal!(selected)
          : same
          ? fresh.body
          : null;
      if (!mounted || !current()) return;
      setState(() {
        _revealing = false;
        _revealed = body;
        _revealedComment = same ? fresh : null;
        _gifEpoch = epoch;
      });
      if (body == null) {
        showMessage(context, l10n.commentMutedRevealFailed, isError: true);
      }
    } catch (error) {
      if (!mounted || !current()) return;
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
        if (widget.onRevealMuted != null ||
            widget.onRevealMutedComment != null) ...[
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
                    width: 14,
                    height: 14,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                : Text(l10n.commentMutedShow),
          ),
        ],
      ],
    );
  }

  Future<void> _toggleReaction() async {
    if (!_reactionScope || _reactionBusy) return;
    final selected = _comment;
    final services = _reactionServices;
    final epoch = services.api.credentialEpoch;
    final l10n = L10n.of(context);
    final target = selected.id;
    bool current() =>
        _reactionScope &&
        _comment.id == target &&
        services.api.credentialEpoch == epoch;
    final queue = services.outbox;
    setState(() => _reactionBusy = true);
    try {
      final review = queue.reviewedReactionFor('COMMENT', target);
      if (review != null) {
        final summary = await queue.reconcileReaction(review);
        if (!mounted || !current()) return;
        if (summary != null) {
          setState(() {
            _comment.viewerReaction = summary.viewerReaction;
            _comment.reactionCount = summary.total;
          });
        }
        if (summary == null ||
            queue.reviewedReactionFor('COMMENT', target) != null) {
          showMessage(context, l10n.postReactionUnconfirmed, isError: true);
        }
        return;
      }
      final pending = queue.pendingReactionFor('COMMENT', target);
      final chosen = pending == null
          ? selected.viewerReaction
          : pending.reactionType;
      String? desired;
      if (chosen == null) {
        final types = await services.reactions.types();
        if (!current()) return;
        desired = types.isEmpty ? 'LIKE' : types.first.key;
      }
      final previous = _comment.viewerReaction, count = _comment.reactionCount;
      final edited = _comment;
      setState(() {
        edited.viewerReaction = desired;
        if (previous == null && desired != null) edited.reactionCount++;
        if (previous != null && desired == null) {
          edited.reactionCount = (count - 1).clamp(0, 1 << 31);
        }
      });
      final outcome = await changeReactionIntent(
        services: services,
        targetType: 'COMMENT',
        targetId: target,
        owner: _reactionOwner!,
        desired: desired,
        current: current,
      );
      if (!mounted || !current()) return;
      switch (outcome.kind) {
        case ReactionIntentKind.confirmed:
          final summary = outcome.summary!;
          setState(() {
            _comment.viewerReaction = summary.viewerReaction;
            _comment.reactionCount = summary.total;
          });
          if (desired != null) {
            services.analytics.record(
              'reaction_added',
              properties: {
                'targetType': 'COMMENT',
                'targetId': target,
                'reactionType': desired,
                'previousType': previous,
              },
            );
          }
        case ReactionIntentKind.queued:
          showMessage(context, l10n.postReactionQueued);
        case ReactionIntentKind.refused:
        case ReactionIntentKind.review:
          if (identical(_comment, edited)) {
            setState(() {
              edited.viewerReaction = previous;
              edited.reactionCount = count;
            });
          }
          showMessage(
            context,
            outcome.kind == ReactionIntentKind.refused
                ? describeError(outcome.error!)
                : l10n.postReactionUnconfirmed,
            isError: true,
          );
        case ReactionIntentKind.retired:
          break;
      }
    } finally {
      if (mounted) setState(() => _reactionBusy = false);
    }
  }

  bool _mayModerate(String action, Comment row) => switch (action) {
    'delete' => row.isOwn,
    'edit' =>
      row.isOwn &&
          row.authorId == _reactionOwner &&
          widget.onReadCurrentComment != null,
    'hide' =>
      row.canModerate &&
          !row.isOwn &&
          row.state == 'PUBLISHED' &&
          !row.pendingReview,
    'approve' =>
      row.canModerate && !row.isOwn && row.state == 'HELD' && row.pendingReview,
    'pin' =>
      row.canModerate &&
          !row.pinned &&
          row.state == 'PUBLISHED' &&
          !row.pendingReview,
    'unpin' => row.canModerate && row.pinned,
    'report' => !row.isOwn && row.id.isNotEmpty,
    'refresh' => true,
    _ => false,
  };

  Future<void> _openOverflow() async {
    if (!_reactionScope ||
        !_reactionServices.session.isValidated ||
        _moderationBusy) {
      return;
    }
    final services = _reactionServices;
    final selected = _comment;
    final epoch = services.api.credentialEpoch;
    final l10n = L10n.of(context);
    final retired = ValueNotifier(false);
    _activeMenuRetired = retired;
    bool current() =>
        _reactionScope &&
        _reactionServices.session.isValidated &&
        !retired.value &&
        identical(_comment, selected) &&
        services.api.credentialEpoch == epoch;
    setState(() => _moderationBusy = true);
    try {
      final policy = _mayModerate('edit', selected) && !_moderationReview
          ? await services.comments.currentEditPolicy()
          : null;
      if (!mounted || !current()) return;
      final editable =
          policy?.allows(selected, _reactionOwner!, DateTime.now()) == true;
      final action = await showModalBottomSheet<String>(
        context: context,
        builder: (context) => ValueListenableBuilder<bool>(
          valueListenable: retired,
          builder: (context, isRetired, _) {
            if (isRetired || !current()) {
              return SafeArea(
                child: Padding(
                  padding: const EdgeInsets.all(Space.x16),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(l10n.deleteAccountScreenSessionChanged),
                      TextButton(
                        onPressed: () => Navigator.of(context).pop(),
                        child: Text(l10n.actionClose),
                      ),
                    ],
                  ),
                ),
              );
            }
            return SafeArea(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (_moderationReview)
                    ListTile(
                      leading: const Icon(Icons.refresh),
                      title: Text(l10n.commentModerationRefresh),
                      subtitle: Text(
                        _editReviewText == null
                            ? l10n.commentModerationUnconfirmed
                            : l10n.commentEditUnconfirmed,
                      ),
                      onTap: () => Navigator.of(context).pop('refresh'),
                    ),
                  if (_moderationReview && _editReviewText != null)
                    Padding(
                      padding: const EdgeInsets.all(Space.x12),
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(maxHeight: 120),
                        child: SingleChildScrollView(
                          child: SelectableText(_editReviewText!),
                        ),
                      ),
                    ),
                  if (!_moderationReview && editable)
                    ListTile(
                      leading: const Icon(Icons.edit_outlined),
                      title: Text(l10n.commentEditTitle),
                      onTap: () => Navigator.of(context).pop('edit'),
                    ),
                  if (!_moderationReview && _mayModerate('delete', selected))
                    ListTile(
                      leading: const Icon(Icons.delete_outline),
                      title: Text(l10n.actionDelete),
                      onTap: () => Navigator.of(context).pop('delete'),
                    ),
                  if (!_moderationReview &&
                      (_mayModerate('pin', selected) ||
                          _mayModerate('unpin', selected)))
                    ListTile(
                      leading: Icon(
                        selected.pinned
                            ? Icons.push_pin_outlined
                            : Icons.push_pin,
                      ),
                      title: Text(
                        selected.pinned ? l10n.commentUnpin : l10n.commentPin,
                      ),
                      subtitle: selected.pinned
                          ? null
                          : Text(l10n.commentPinBody),
                      onTap: () => Navigator.of(
                        context,
                      ).pop(selected.pinned ? 'unpin' : 'pin'),
                    ),
                  if (!_moderationReview && _mayModerate('hide', selected))
                    ListTile(
                      leading: const Icon(Icons.visibility_off_outlined),
                      title: Text(l10n.commentHide),
                      subtitle: Text(l10n.commentHideBody),
                      onTap: () => Navigator.of(context).pop('hide'),
                    ),
                  if (!_moderationReview && _mayModerate('approve', selected))
                    ListTile(
                      leading: const Icon(Icons.check_circle_outline),
                      title: Text(l10n.commentApprove),
                      onTap: () => Navigator.of(context).pop('approve'),
                    ),
                  if (_mayModerate('report', selected))
                    ListTile(
                      leading: const Icon(Icons.flag_outlined),
                      title: Text(l10n.actionReport),
                      onTap: () => Navigator.of(context).pop('report'),
                    ),
                ],
              ),
            );
          },
        ),
      );
      if (action == null ||
          !mounted ||
          !current() ||
          !_mayModerate(action, _comment)) {
        return;
      }
      if (action == 'refresh') {
        if (_editReviewText != null) {
          // An automatic list refresh cannot silently clear an uncertain
          // edit. This user-chosen read reviews the exact own row, never
          // replays the previous PATCH.
          Comment? exact;
          try {
            exact = await widget.onReadCurrentComment?.call(selected);
          } catch (_) {}
          if (!mounted || !current()) return;
          if (exact == null ||
              exact.id != selected.id ||
              exact.postId != selected.postId ||
              !exact.isOwn ||
              exact.authorId != _reactionOwner ||
              exact.bodyWithheld) {
            showMessage(context, l10n.commentEditCurrentChanged, isError: true);
            return;
          }
          setState(() {
            _editReviewText = null;
            _moderationReview = false;
          });
        }
        await widget.onChanged();
        return;
      }
      if (action == 'report') {
        await showReportSheet(
          context,
          targetType: 'COMMENT',
          targetId: selected.id,
          sourceSurface: 'POST_DETAIL',
          targetScopeCurrent: current,
        );
        return;
      }
      if (_moderationReview) return;
      if (action == 'edit' && policy != null) {
        await _editOwn(selected, policy, current, retired);
        return;
      }
      switch (action) {
        case 'delete':
          final confirmed = await confirmDestructive(
            context,
            title: l10n.commentDeleteTitle,
            message: l10n.postDeleteBody,
            confirmLabel: l10n.actionDelete,
          );
          if (!confirmed || !current() || !_mayModerate(action, _comment)) {
            return;
          }
          await services.comments.delete(selected.id);
        case 'hide':
          await services.comments.hide(selected.id);
        case 'approve':
          await services.comments.approve(selected);
        case 'pin':
        case 'unpin':
          await services.comments.pin(selected, pinned: action == 'pin');
        default:
          return;
      }
      if (!mounted || !current()) return;
      if (action == 'pin' || action == 'unpin') {
        showMessage(
          context,
          action == 'pin' ? l10n.commentPinned : l10n.commentUnpinned,
        );
      }
      await widget.onChanged();
    } catch (error) {
      if (!mounted || !current()) return;
      if (reactionDefiniteRefusal(error)) {
        showMessage(context, describeError(error), isError: true);
      } else {
        setState(() => _moderationReview = true);
        showMessage(context, l10n.commentModerationUnconfirmed, isError: true);
      }
    } finally {
      if (identical(_activeMenuRetired, retired)) _activeMenuRetired = null;
      retired.dispose();
      if (mounted) setState(() => _moderationBusy = false);
    }
  }

  Future<void> _editOwn(
    Comment selected,
    CommentEditPolicy policy,
    bool Function() current,
    ValueNotifier<bool> retired,
  ) async {
    final read = widget.onReadCurrentComment;
    final owner = _reactionOwner;
    if (read == null || owner == null || !current()) return;
    final l10n = L10n.of(context);
    Comment? fresh;
    try {
      fresh = await read(selected);
    } catch (_) {}
    if (!mounted || !current()) return;
    if (fresh == null ||
        !CommentService.sameEditableComment(selected, fresh, owner) ||
        !policy.allows(fresh, owner, DateTime.now())) {
      showMessage(context, l10n.commentEditCurrentChanged, isError: true);
      await widget.onChanged();
      return;
    }
    final body = await showDialog<String>(
      context: context,
      builder: (context) => _CommentEditDialog(
        initial: fresh!.body,
        maxChars: policy.maxChars,
        current: current,
        retired: retired,
      ),
    );
    if (body == null || !mounted || !current()) return;
    Comment? beforeWrite;
    try {
      beforeWrite = await read(selected);
    } catch (_) {}
    if (!mounted || !current()) return;
    if (beforeWrite == null ||
        !CommentService.sameEditableComment(selected, beforeWrite, owner)) {
      showMessage(context, l10n.commentEditCurrentChanged, isError: true);
      await widget.onChanged();
      return;
    }
    try {
      final updated = await _reactionServices.comments.editExact(
        beforeWrite,
        body: body,
        owner: owner,
        scopeCurrent: current,
      );
      if (!mounted || !current()) return;
      setState(() {
        _editedComment = selected.withVerifiedEdit(updated);
        _gifEpoch = _reactionServices.api.credentialEpoch;
      });
      showMessage(
        context,
        updated.pendingReview ? l10n.postCommentHeld : l10n.commentEditSaved,
      );
      await widget.onChanged();
    } catch (error) {
      if (!mounted || !current()) return;
      if (error is CommentEditPreflightUnavailable ||
          reactionDefiniteRefusal(error)) {
        showMessage(
          context,
          error is CommentEditPreflightUnavailable
              ? l10n.commentEditCurrentChanged
              : describeError(error),
          isError: true,
        );
      } else {
        setState(() {
          _moderationReview = true;
          _editReviewText = body;
        });
        showMessage(context, l10n.commentEditUnconfirmed, isError: true);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!_reactionScope) return const SizedBox.shrink();
    final colors = context.colors;
    final l10n = L10n.of(context);
    final replies = _comment.replies;
    final visibleReplies = _expanded ? replies : replies.take(2).toList();
    final gifProjection = _gifEpoch == _reactionServices.api.credentialEpoch
        ? (_revealedComment ?? _comment)
        : null;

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
                  child: Avatar(
                    label: _comment.authorTitle,
                    seed: _comment.authorId,
                    size: 30,
                  ),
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
                              style: const TextStyle(
                                fontWeight: FontWeight.w600,
                                fontSize: 13,
                              ),
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                          const SizedBox(width: Space.x6),
                          Text(
                            relativeTime(_comment.createdAt),
                            style: TextStyle(
                              color: colors.textSubtle,
                              fontSize: 11,
                            ),
                          ),
                          if (_comment.editedAt != null) ...[
                            const SizedBox(width: Space.x6),
                            Flexible(
                              child: Text(
                                l10n.commentEditedLabel,
                                style: TextStyle(
                                  color: colors.textSubtle,
                                  fontSize: 11,
                                ),
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                          ],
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
                          padding: const EdgeInsetsDirectional.only(
                            bottom: Space.x4,
                          ),
                          child: Text(
                            l10n.commentMutedShown,
                            style: TextStyle(
                              color: colors.textSubtle,
                              fontSize: 11,
                            ),
                          ),
                        ),
                      if (_body.trim().isEmpty)
                        Text(
                          _body,
                          style: const TextStyle(fontSize: 14, height: 1.4),
                        )
                      else
                        TranslatableText(
                          targetType: 'COMMENT',
                          targetId: _comment.id,
                          language: widget.postLanguage,
                          textStyle: const TextStyle(fontSize: 14, height: 1.4),
                          child: Text(
                            _body,
                            style: const TextStyle(fontSize: 14, height: 1.4),
                          ),
                        ),
                      if (gifProjection != null &&
                          (gifProjection.gif != null ||
                              gifProjection.gifUnavailable))
                        CommentGifView(
                          key: ObjectKey(gifProjection),
                          gif: gifProjection.gif,
                        ),
                      if (_comment.pendingReview)
                        Padding(
                          padding: const EdgeInsetsDirectional.only(
                            top: Space.x6,
                          ),
                          // This explanatory badge is intentionally
                          // allowed to wrap at narrow reel/indented widths.
                          child: Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: Space.x8,
                              vertical: Space.x2,
                            ),
                            decoration: BoxDecoration(
                              color: colors.warningSubtle,
                              borderRadius: BorderRadius.circular(Radii.sm),
                            ),
                            child: Text(
                              l10n.postCommentHeld,
                              style: TextStyle(
                                color: colors.warning,
                                fontSize: 11,
                                fontWeight: FontWeight.w500,
                              ),
                            ),
                          ),
                        ),
                      Row(
                        children: [
                          ListenableBuilder(
                            listenable: _reactionServices.outbox,
                            builder: (context, _) {
                              final queue = _reactionServices.outbox;
                              final review = queue.reviewedReactionFor(
                                'COMMENT',
                                _comment.id,
                              );
                              final pending = queue.pendingReactionFor(
                                'COMMENT',
                                _comment.id,
                              );
                              final reacted =
                                  (pending == null
                                      ? _comment.viewerReaction
                                      : pending.reactionType) !=
                                  null;
                              return ActionButton(
                                icon: review != null && !_reactionBusy
                                    ? Icons.error_outline
                                    : reacted
                                    ? Icons.thumb_up_alt_rounded
                                    : Icons.thumb_up_alt_outlined,
                                label: _comment.reactionCount == 0
                                    ? ''
                                    : '${_comment.reactionCount}',
                                active: reacted,
                                onTap: _reactionBusy ? null : _toggleReaction,
                                semanticLabel: review != null && !_reactionBusy
                                    ? l10n.postReactionCheck
                                    : pending != null
                                    ? l10n.postReactionPending
                                    : l10n.commentLike,
                              );
                            },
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
                  onPressed: _moderationBusy ? null : _openOverflow,
                  icon: Icon(
                    Icons.more_horiz,
                    size: 16,
                    color: colors.textMuted,
                  ),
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
              onRevealMutedComment: widget.onRevealMutedComment,
              onReadCurrentComment: widget.onReadCurrentComment,
              postLanguage: widget.postLanguage,
            ),
          if (replies.length > 2 && !_expanded)
            Padding(
              padding: const EdgeInsetsDirectional.only(
                start: Space.x40,
                top: Space.x4,
              ),
              child: TextButton(
                onPressed: () => setState(() => _expanded = true),
                style: TextButton.styleFrom(
                  visualDensity: VisualDensity.compact,
                  minimumSize: const Size(0, 36),
                ),
                child: Text(
                  '${l10n.postShowMoreReplies} (${replies.length - 2})',
                ),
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
class _CommentEditDialog extends StatefulWidget {
  const _CommentEditDialog({
    required this.initial,
    required this.maxChars,
    required this.current,
    required this.retired,
  });
  final String initial;
  final int maxChars;
  final bool Function() current;
  final ValueNotifier<bool> retired;

  @override
  State<_CommentEditDialog> createState() => _CommentEditDialogState();
}

class _CommentEditDialogState extends State<_CommentEditDialog> {
  late final TextEditingController _controller;
  @override
  void initState() {
    super.initState();
    _controller = TextEditingController(text: widget.initial);
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    return ValueListenableBuilder<bool>(
      valueListenable: widget.retired,
      builder: (context, dead, _) {
        if (dead || !widget.current()) {
          return AlertDialog(
            content: Text(l10n.deleteAccountScreenSessionChanged),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(context).pop(),
                child: Text(l10n.actionClose),
              ),
            ],
          );
        }
        final normalized = _controller.text.trim().replaceAll(
          RegExp(r'\n{3,}'),
          '\n\n',
        );
        final valid =
            normalized.isNotEmpty &&
            normalized != widget.initial &&
            normalized.runes.length <= widget.maxChars;
        return AlertDialog(
          title: Text(l10n.commentEditTitle),
          content: TextField(
            key: const Key('comment-edit-field'),
            controller: _controller,
            autofocus: true,
            maxLines: 5,
            maxLength: widget.maxChars,
            onChanged: (_) => setState(() {}),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: Text(l10n.actionCancel),
            ),
            TextButton(
              key: const Key('comment-edit-save'),
              onPressed: valid && widget.current()
                  ? () => Navigator.of(context).pop(_controller.text)
                  : null,
              child: Text(l10n.actionSave),
            ),
          ],
        );
      },
    );
  }
}

class QueuedCommentTile extends StatelessWidget {
  const QueuedCommentTile({
    super.key,
    required this.entry,
    this.reviewed = false,
    this.onDiscard,
  });

  final OutboxEntry entry;
  final bool reviewed;
  final VoidCallback? onDiscard;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Padding(
      padding: const EdgeInsetsDirectional.fromSTEB(
        Space.x16,
        Space.x12,
        Space.x8,
        0,
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(
            reviewed ? Icons.error_outline : Icons.schedule_send_outlined,
            size: 18,
            color: reviewed ? colors.warning : colors.textSubtle,
          ),
          const SizedBox(width: Space.x8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (entry.commentGifMediaId != null)
                  Text(
                    l10n.commentGifAttachment,
                    style: TextStyle(color: colors.textMuted),
                  ),
                Text(
                  entry.body,
                  style: TextStyle(color: colors.textMuted, height: 1.4),
                ),
                const SizedBox(height: Space.x4),
                Text(
                  reviewed
                      ? l10n.commentReviewRequired
                      : l10n.commentWaitingToSend,
                  style: TextStyle(color: colors.textSubtle, fontSize: 12),
                ),
                if (reviewed && onDiscard != null)
                  TextButton(
                    onPressed: onDiscard,
                    child: Text(l10n.composerDiscard),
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
  const HeldCommentsSection({
    super.key,
    required this.comments,
    required this.onChanged,
  });

  final List<Comment> comments;
  final Future<void> Function() onChanged;

  @override
  State<HeldCommentsSection> createState() => _HeldCommentsSectionState();
}

class _HeldCommentsSectionState extends State<HeldCommentsSection> {
  final _busy = <String>{};
  final _review = <String>{};
  late final Services _services;
  late final String? _owner;
  late final int _session;
  StreamSubscription<void>? _credentials;
  bool _retired = false;

  bool get _current =>
      mounted &&
      !_retired &&
      _owner != null &&
      _services.api.hasSession &&
      _services.session.isValidated &&
      _services.session.status == AuthStatus.signedIn &&
      _services.session.profileCacheOwner == _owner &&
      _services.api.sessionGeneration == _session;

  List<Comment> get _held => widget.comments
      .where(
        (row) => row.canModerate && row.state == 'HELD' && row.pendingReview,
      )
      .toList(growable: false);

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
  }

  void _scopeChanged() {
    if (!mounted || _retired || _current) return;
    setState(() => _retired = true);
  }

  @override
  void didUpdateWidget(covariant HeldCommentsSection oldWidget) {
    super.didUpdateWidget(oldWidget);
    _review.removeWhere((id) => !_held.any((row) => row.id == id));
  }

  @override
  void dispose() {
    _services.session.removeListener(_scopeChanged);
    _credentials?.cancel();
    super.dispose();
  }

  Future<void> _approve(Comment selected) async {
    if (!_current ||
        _busy.contains(selected.id) ||
        _review.contains(selected.id) ||
        !_held.any((row) => identical(row, selected))) {
      return;
    }
    final epoch = _services.api.credentialEpoch;
    final l10n = L10n.of(context);
    bool current() =>
        _current &&
        _services.api.credentialEpoch == epoch &&
        _held.any((row) => identical(row, selected));
    setState(() => _busy.add(selected.id));
    try {
      await _services.comments.approve(selected);
      if (!mounted || !current()) return;
      showMessage(context, l10n.commentHeldApproved);
      await widget.onChanged();
    } catch (error) {
      if (!mounted || !current()) return;
      if (reactionDefiniteRefusal(error)) {
        showMessage(context, describeError(error), isError: true);
      } else {
        setState(() => _review.add(selected.id));
        showMessage(context, l10n.commentModerationUnconfirmed, isError: true);
      }
    } finally {
      if (mounted) setState(() => _busy.remove(selected.id));
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!_current || _held.isEmpty) return const SizedBox.shrink();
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
            l10n.commentHeldTitle(_held.length),
            style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
          ),
          const SizedBox(height: Space.x4),
          Text(
            l10n.commentHeldLead,
            style: TextStyle(
              color: colors.textMuted,
              fontSize: 12,
              height: 1.4,
            ),
          ),
          for (final comment in _held)
            Padding(
              padding: const EdgeInsets.only(top: Space.x12),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Avatar(
                    label: comment.authorTitle,
                    seed: comment.authorId,
                    size: 28,
                  ),
                  const SizedBox(width: Space.x8),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          '${comment.authorTitle} · ${relativeTime(comment.createdAt)}',
                          style: const TextStyle(
                            fontWeight: FontWeight.w600,
                            fontSize: 13,
                          ),
                          overflow: TextOverflow.ellipsis,
                        ),
                        const SizedBox(height: 2),
                        Text(
                          comment.body,
                          style: const TextStyle(fontSize: 14, height: 1.4),
                        ),
                        if (!comment.bodyWithheld &&
                            (comment.gif != null || comment.gifUnavailable))
                          CommentGifView(
                            key: ObjectKey(comment),
                            gif: comment.gif,
                          ),
                        const SizedBox(height: Space.x6),
                        if (_busy.contains(comment.id))
                          const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        else
                          Wrap(
                            spacing: Space.x8,
                            children: [
                              if (_review.contains(comment.id))
                                TextButton(
                                  onPressed: () =>
                                      _current ? widget.onChanged() : null,
                                  child: Text(l10n.commentModerationRefresh),
                                )
                              else
                                OutlinedButton(
                                  onPressed: () => _approve(comment),
                                  style: OutlinedButton.styleFrom(
                                    minimumSize: const Size(0, 36),
                                  ),
                                  child: Text(l10n.commentApprove),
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
