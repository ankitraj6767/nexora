import 'dart:async';
import 'dart:math';

import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/event.dart';
import '../../models/post.dart';
import '../../services/services.dart';
import '../../services/post_service.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';
import '../home/post_card.dart';

/// An event's discussion thread (`GET /events/{id}/discussion`), with a composer for the people who may post.
///
/// Every entry is an ordinary post, so it renders through the same [PostCard] the feed uses — reactions,
/// comments, saving and reporting work exactly as anywhere else, and the server applies the event's gate to
/// each of those routes.
///
/// Who may post is [Event.canDiscuss], derived from the event view the way `EventDiscussionController`
/// documents. Somebody who may not is told why rather than shown a composer whose submit would be refused.
/// A host or co-host gets a visible **Remove** on other people's entries; an author gets **Delete** on their
/// own (the same `DELETE /posts/{id}` the card's own menu uses). Both confirm first — neither can be undone.
class EventDiscussionSection extends StatefulWidget {
  const EventDiscussionSection({
    super.key,
    required this.event,
    this.scopeCurrent,
    this.scopeRetired,
  });

  final Event event;
  final bool Function()? scopeCurrent;
  final ValueListenable<bool>? scopeRetired;

  @override
  State<EventDiscussionSection> createState() => _EventDiscussionSectionState();
}

class _EventDiscussionSectionState extends State<EventDiscussionSection> {
  final _composer = TextEditingController();
  late final Services _services;
  String? _owner;
  late String _target;
  late int _epoch, _session;
  StreamSubscription<void>? _credentials;
  bool _retired = false;
  int _listGeneration = 0, _reviewSequence = 0;
  bool _reviewLoaded = false, _reviewError = false;
  String? _attemptId;
  String get _contextId => 'discussion:$_target';
  String? get _actor =>
      _services.api.hasSession &&
          _services.session.isValidated &&
          _services.session.status == AuthStatus.signedIn
      ? _services.session.profileCacheOwner
      : null;
  bool get _current =>
      mounted &&
      !_retired &&
      _owner != null &&
      _owner == _actor &&
      _epoch == _services.api.credentialEpoch &&
      _session == _services.api.sessionGeneration &&
      _target == widget.event.id &&
      (widget.scopeCurrent?.call() ?? true);

  List<Post> _items = const [];
  String? _nextCursor;
  Object? _error, _moreError;
  bool _loading = true,
      _loadingMore = false,
      _posting = false,
      _restartRequired = false;
  final _seenCursors = <String>{};
  final _removing = <String>{}, _removalReview = <String>{};
  static const _pageSize = 20, _bodyMax = 5000;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _actor;
    _epoch = _services.api.credentialEpoch;
    _session = _services.api.sessionGeneration;
    _target = widget.event.id;
    _services.session.addListener(_retireIfChanged);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _retireIfChanged(),
    );
    _composer.addListener(() {
      if (mounted && !_retired) setState(() {});
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_current) {
        unawaited(_load());
        unawaited(_loadReview());
      }
    });
  }

  @override
  void didUpdateWidget(EventDiscussionSection oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.event.id != widget.event.id ||
        oldWidget.event.canDiscuss != widget.event.canDiscuss ||
        oldWidget.event.canManage != widget.event.canManage) {
      _retireIfChanged(force: true);
    }
  }

  void _retireIfChanged({bool force = false}) {
    if (!mounted || _retired || (!force && _current)) return;
    _retired = true;
    _listGeneration++;
    _reviewSequence++;
    _composer.clear();
    setState(() {
      _items = const [];
      _nextCursor = null;
      _seenCursors.clear();
      _restartRequired = false;
      _removing.clear();
      _removalReview.clear();
      _attemptId = null;
    });
  }

  @override
  void dispose() {
    _services.session.removeListener(_retireIfChanged);
    _credentials?.cancel();
    _composer.dispose();
    super.dispose();
  }

  Future<void> _loadReview() async {
    if (!_current) return;
    final sequence = ++_reviewSequence, owner = _owner!;
    bool current() => _current && sequence == _reviewSequence;
    setState(() {
      _reviewLoaded = false;
      _reviewError = false;
    });
    try {
      final entry = await _services.store.readEventReview(
        _contextId,
        viewerId: owner,
      );
      if (!current()) return;
      if (entry != null) {
        final payload = entry['payload'];
        if (payload is! Map<String, dynamic> ||
            payload['body'] is! String ||
            !PostService.validDiscussionBody(payload['body'] as String)) {
          throw const FormatException('Invalid discussion review');
        }
        // A current visible reader without posting standing may discard
        // their local marker, but no attempted text is painted.
        if (widget.event.canDiscuss) _composer.text = payload['body'] as String;
      }
      setState(() {
        _attemptId = entry?['attemptId'] as String?;
        _reviewLoaded = true;
      });
    } catch (_) {
      if (current()) setState(() => _reviewError = true);
    }
  }

  Future<void> _load() async {
    if (!_current || _posting) return;
    if (_restartRequired) {
      await _restartPage();
      return;
    }
    final generation = ++_listGeneration;
    setState(() {
      _loading = true;
      _loadingMore = false;
      _error = null;
      _moreError = null;
      _restartRequired = false;
      _items = const [];
      _nextCursor = null;
      _seenCursors.clear();
    });
    try {
      final page = await _services.posts.eventDiscussion(
        _target,
        limit: _pageSize,
      );
      if (!_current || generation != _listGeneration) return;
      setState(() {
        _items = page.items;
        _nextCursor = page.nextCursor;
        if (_nextCursor != null) _seenCursors.add(_nextCursor!);
        _loading = false;
        _removing.clear();
        _removalReview.clear();
      });
    } catch (error) {
      if (!_current || generation != _listGeneration) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _loadMore({bool explicit = false}) async {
    final cursor = _nextCursor;
    if (!_current ||
        cursor == null ||
        _loadingMore ||
        _loading ||
        _restartRequired ||
        (_moreError != null && !explicit)) {
      return;
    }
    final generation = _listGeneration;
    setState(() {
      _loadingMore = true;
      _moreError = null;
    });
    try {
      final page = await _services.posts.eventDiscussion(
        _target,
        cursor: cursor,
        limit: _pageSize,
      );
      if (!_current || generation != _listGeneration || _nextCursor != cursor) {
        return;
      }
      if (page.nextCursor != null && _seenCursors.contains(page.nextCursor)) {
        throw const FormatException('Discussion continuation repeated');
      }
      final seen = _items.map((post) => post.id).toSet();
      setState(() {
        _items = [..._items, ...page.items.where((post) => seen.add(post.id))];
        _nextCursor = page.nextCursor;
        if (_nextCursor != null) _seenCursors.add(_nextCursor!);
        _loadingMore = false;
      });
    } catch (error) {
      if (!_current || generation != _listGeneration || _nextCursor != cursor) {
        return;
      }
      setState(() {
        _loadingMore = false;
        if (error is ApiException && (error.isForbidden || error.isNotFound)) {
          // A definitive loss of thread visibility is not a retryable
          // continuation failure. Retire the existing window and token.
          _items = const [];
          _nextCursor = null;
          _seenCursors.clear();
          _error = error;
          _restartRequired = false;
          _moreError = null;
          _removing.clear();
          _removalReview.clear();
        } else {
          _moreError = error;
          if (error is ApiException &&
              error.status == 400 &&
              error.code == 'INVALID_CURSOR') {
            _nextCursor = null;
            _restartRequired = true;
          }
        }
      });
    }
  }

  /// Explicitly replace the retired thread window without clearing a
  /// user's draft or previously visible entries on a transient failure.
  Future<void> _restartPage() async {
    if (!_current ||
        !_restartRequired ||
        _loadingMore ||
        _loading ||
        _posting ||
        _removing.isNotEmpty) {
      return;
    }
    final generation = ++_listGeneration;
    setState(() => _loadingMore = true);
    try {
      final page = await _services.posts.eventDiscussion(
        _target,
        limit: _pageSize,
      );
      if (!_current || generation != _listGeneration) return;
      setState(() {
        _items = page.items;
        _nextCursor = page.nextCursor;
        _seenCursors.clear();
        if (_nextCursor != null) _seenCursors.add(_nextCursor!);
        _loadingMore = false;
        _restartRequired = false;
        _moreError = null;
        _removing.clear();
        _removalReview.clear();
      });
    } catch (error) {
      if (!_current || generation != _listGeneration) return;
      setState(() {
        _loadingMore = false;
        if (error is ApiException && (error.isForbidden || error.isNotFound)) {
          _items = const [];
          _nextCursor = null;
          _seenCursors.clear();
          _error = error;
          _restartRequired = false;
          _moreError = null;
          _removing.clear();
          _removalReview.clear();
        } else {
          _moreError = error;
        }
      });
    }
  }

  Future<void> _post() async {
    final body = _composer.text.trim();
    if (!_current ||
        !widget.event.canDiscuss ||
        !_reviewLoaded ||
        _reviewError ||
        _attemptId != null ||
        _posting ||
        _loading ||
        (_restartRequired && _loadingMore) ||
        _error != null ||
        !PostService.validDiscussionBody(body)) {
      return;
    }
    final l10n = L10n.of(context),
        owner = _owner!,
        contextId = _contextId,
        generation = _services.store.privatePageGeneration,
        attempt =
            'discussion-${DateTime.now().microsecondsSinceEpoch.toRadixString(36)}-${Random.secure().nextInt(1 << 32).toRadixString(36)}';
    setState(() => _posting = true);
    bool reserved;
    try {
      reserved = await _services.store.reserveEventReview(
        contextId,
        attempt,
        {'body': body},
        viewerId: owner,
        generation: generation,
      );
    } catch (_) {
      if (mounted && _current) {
        setState(() => _posting = false);
        showMessage(
          context,
          l10n.eventDiscussionDraftUnavailable,
          isError: true,
        );
      }
      return;
    }
    if (!_current) {
      if (reserved) {
        await _services.store
            .clearEventReview(
              contextId,
              attempt,
              viewerId: owner,
              generation: generation,
            )
            .catchError((_) => false);
      }
      return;
    }
    if (!reserved) {
      setState(() => _posting = false);
      await _loadReview();
      if (mounted && _current && _attemptId == null) {
        showMessage(
          context,
          l10n.eventDiscussionDraftUnavailable,
          isError: true,
        );
      }
      return;
    }
    _attemptId = attempt;
    try {
      final post = await _services.posts.postToEventDiscussion(
        _target,
        body,
        owner: owner,
      );
      if (!mounted || !_current) return;
      unawaited(
        _services.store
            .clearEventReview(
              contextId,
              attempt,
              viewerId: owner,
              generation: generation,
            )
            .then<void>((_) {})
            .catchError((_) {}),
      );
      _composer.clear();
      setState(() {
        _items = [post, ..._items.where((row) => row.id != post.id)];
        _posting = false;
        _attemptId = null;
      });
      showMessage(context, l10n.eventDiscussionPosted);
    } catch (_) {
      if (_current) setState(() => _posting = false);
    }
  }

  Future<void> _discardReview() async {
    final attempt = _attemptId;
    if (!_current || attempt == null || _posting) return;
    final l10n = L10n.of(context),
        owner = _owner!,
        contextId = _contextId,
        generation = _services.store.privatePageGeneration;
    final confirmed = await confirmDestructive(
      context,
      title: l10n.eventDiscussionDiscardReview,
      message: l10n.eventDiscussionDiscardReviewBody,
      confirmLabel: l10n.eventDiscussionDiscardReview,
    );
    if (!confirmed || !mounted || !_current || _attemptId != attempt) return;
    bool cleared = false;
    try {
      cleared = await _services.store.clearEventReview(
        contextId,
        attempt,
        viewerId: owner,
        generation: generation,
      );
    } catch (_) {}
    if (!mounted || !_current || _attemptId != attempt) return;
    if (!cleared) {
      showMessage(context, l10n.stateErrorGeneric, isError: true);
      return;
    }
    _composer.clear();
    setState(() => _attemptId = null);
  }

  Future<void> _remove(Post post, {required bool asHost}) async {
    if (!_current ||
        (_restartRequired && _loadingMore) ||
        !_items.contains(post) ||
        _removing.contains(post.id) ||
        _removalReview.contains(post.id) ||
        (asHost ? !widget.event.canManage : !post.isOwn)) {
      return;
    }
    final l10n = L10n.of(context), generation = _listGeneration;
    bool selected() =>
        _current &&
        generation == _listGeneration &&
        _items.contains(post) &&
        (asHost ? widget.event.canManage : post.isOwn);
    final confirmed = await confirmDestructive(
      context,
      title: asHost ? l10n.eventDiscussionRemoveTitle : l10n.postDeleteTitle,
      message: asHost ? l10n.eventDiscussionRemoveBody : l10n.postDeleteBody,
      confirmLabel: asHost ? l10n.actionRemove : l10n.actionDelete,
    );
    if (!confirmed || !mounted || !selected()) return;
    setState(() => _removing.add(post.id));
    try {
      if (asHost) {
        await _services.posts.removeFromEventDiscussion(_target, post.id);
      } else {
        await _services.posts.delete(post.id);
      }
      if (!mounted || !selected()) return;
      setState(() {
        _items = _items.where((item) => item.id != post.id).toList();
        _removing.remove(post.id);
      });
      showMessage(
        context,
        asHost ? l10n.eventDiscussionRemoved : l10n.postDeleted,
      );
    } catch (_) {
      if (selected()) {
        setState(() {
          _removing.remove(post.id);
          _removalReview.add(post.id);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!_current) return const SizedBox.shrink();
    final l10n = L10n.of(context);
    final colors = context.colors;
    final event = widget.event;
    return Column(
      key: const Key('event-discussion'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          header: true,
          child: Text(
            l10n.eventDiscussionTitle,
            style: TextStyle(
              color: colors.textSubtle,
              fontSize: 11,
              fontWeight: FontWeight.w600,
              letterSpacing: 0.6,
            ),
          ),
        ),
        const SizedBox(height: Space.x8),
        if (_reviewError)
          NoticeBanner(
            message: l10n.eventDiscussionDraftUnavailable,
            icon: Icons.info_outline,
            tone: NoticeTone.warning,
            actionLabel: l10n.actionRetry,
            onAction: _loadReview,
          ),
        if (_attemptId != null && !_posting) ...[
          NoticeBanner(
            message: l10n.eventDiscussionReviewRequired,
            icon: Icons.info_outline,
            tone: NoticeTone.warning,
            actionLabel: l10n.eventDiscussionRefreshCurrent,
            onAction: _load,
          ),
          TextButton(
            onPressed: _discardReview,
            child: Text(l10n.eventDiscussionDiscardReview),
          ),
        ],
        if (event.canDiscuss) _composerRow(l10n) else _cannotPost(l10n, event),
        if (_removalReview.isNotEmpty)
          NoticeBanner(
            message: l10n.eventDiscussionRemovalUnconfirmed,
            icon: Icons.info_outline,
            tone: NoticeTone.warning,
            actionLabel: _posting ? null : l10n.eventDiscussionRefreshCurrent,
            onAction: _load,
          ),
        const SizedBox(height: Space.x12),
        ..._thread(l10n, event),
      ],
    );
  }

  Widget _composerRow(L10n l10n) {
    final editable =
        !_posting &&
        !_loading &&
        _error == null &&
        _reviewLoaded &&
        !_reviewError &&
        _attemptId == null;
    final canSend =
        editable &&
        !(_restartRequired && _loadingMore) &&
        PostService.validDiscussionBody(_composer.text.trim());
    return Row(
      crossAxisAlignment: CrossAxisAlignment.end,
      children: [
        Expanded(
          child: TextField(
            key: const Key('event-discussion-composer'),
            controller: _composer,
            enabled: editable,
            minLines: 1,
            maxLines: 5,
            maxLength: _bodyMax,
            textCapitalization: TextCapitalization.sentences,
            decoration: InputDecoration(
              labelText: l10n.eventDiscussionComposerLabel,
              hintText: l10n.eventDiscussionComposerHint,
              counterText: '',
            ),
          ),
        ),
        const SizedBox(width: Space.x8),
        FilledButton(
          key: const Key('event-discussion-post'),
          onPressed: canSend ? _post : null,
          style: FilledButton.styleFrom(
            minimumSize: const Size(
              kMinInteractiveDimension,
              kMinInteractiveDimension,
            ),
          ),
          child: _posting
              ? const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(
                    strokeWidth: 2,
                    color: Colors.white,
                  ),
                )
              : Text(l10n.actionPost),
        ),
      ],
    );
  }

  Widget _cannotPost(L10n l10n, Event event) {
    final colors = context.colors;
    return Container(
      padding: const EdgeInsets.all(Space.x12),
      decoration: BoxDecoration(
        color: colors.surfaceSunken,
        borderRadius: BorderRadius.circular(Radii.md),
      ),
      child: Row(
        children: [
          Icon(Icons.info_outline, size: 16, color: colors.textMuted),
          const SizedBox(width: Space.x8),
          Expanded(
            child: Text(
              event.isCancelled
                  ? l10n.eventDiscussionCancelledNotice
                  : l10n.eventDiscussionNoStakeNotice,
              style: TextStyle(
                color: colors.textMuted,
                fontSize: 13,
                height: 1.4,
              ),
            ),
          ),
        ],
      ),
    );
  }

  List<Widget> _thread(L10n l10n, Event event) {
    if (_loading) {
      return const [
        Padding(
          padding: EdgeInsets.symmetric(vertical: Space.x24),
          child: Center(child: CircularProgressIndicator.adaptive()),
        ),
      ];
    }
    if (_error != null) {
      return [ErrorStateView(error: _error!, onRetry: _load)];
    }
    if (_items.isEmpty && _nextCursor == null && !_restartRequired) {
      return [
        EmptyStateView(
          title: l10n.eventDiscussionEmptyTitle,
          message: event.canDiscuss
              ? l10n.eventDiscussionEmptyCanPost
              : l10n.eventDiscussionEmptyReadOnly,
          icon: Icons.forum_outlined,
        ),
      ];
    }
    return [
      for (final post in _items) _entry(l10n, event, post),
      if (_loadingMore)
        const PaginationFooter(isLoading: true)
      else if (_restartRequired)
        Padding(
          padding: const EdgeInsets.all(Space.x16),
          child: Column(
            children: [
              Text(describeError(_moreError!), textAlign: TextAlign.center),
              TextButton.icon(
                key: const Key('event-discussion-reload'),
                onPressed: _posting || _removing.isNotEmpty
                    ? null
                    : _restartPage,
                icon: const Icon(Icons.refresh),
                label: Text(l10n.eventDiscussionRefreshCurrent),
              ),
            ],
          ),
        )
      else if (_moreError != null)
        PaginationFooter(
          isLoading: false,
          error: _moreError,
          onRetry: () => _loadMore(explicit: true),
        )
      else if (_nextCursor != null)
        Center(
          child: TextButton(
            key: const Key('event-discussion-more'),
            onPressed: () => _loadMore(explicit: true),
            style: TextButton.styleFrom(
              minimumSize: const Size(
                kMinInteractiveDimension,
                kMinInteractiveDimension,
              ),
            ),
            child: Text(l10n.eventDiscussionLoadMore),
          ),
        ),
    ];
  }

  Widget _entry(L10n l10n, Event event, Post post) {
    final removing =
        _removing.contains(post.id) || _removalReview.contains(post.id);
    // An author deletes their own entry; a host removes anybody else's. A host's own entry is theirs to delete.
    final (label, semantics, asHost) = post.isOwn
        ? (l10n.actionDelete, l10n.eventDiscussionDeleteOwnLabel, false)
        : event.canManage
        ? (
            l10n.actionRemove,
            l10n.eventDiscussionRemoveLabel(post.bylineTitle),
            true,
          )
        : (null, null, false);
    return Padding(
      padding: const EdgeInsets.only(bottom: Space.x8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          AbsorbPointer(
            absorbing: removing,
            child: PostCard(
              key: ValueKey('event-discussion-${post.id}'),
              post: post,
              privateScopeCurrent: () => _current,
              privateScopeRetired: widget.scopeRetired,
              onChanged: () {
                if (_current) setState(() {});
              },
              onRemoved: () {
                if (_current) {
                  setState(
                    () => _items = _items
                        .where((item) => item.id != post.id)
                        .toList(),
                  );
                }
              },
              onEdited: (updated) {
                if (_current && updated.id == post.id) {
                  setState(
                    () => _items = [
                      for (final row in _items)
                        row.id == post.id ? updated : row,
                    ],
                  );
                }
              },
            ),
          ),
          if (label != null)
            Align(
              alignment: AlignmentDirectional.centerEnd,
              child: Semantics(
                button: true,
                label: semantics,
                excludeSemantics: true,
                child: TextButton.icon(
                  onPressed: removing
                      ? null
                      : () => _remove(post, asHost: asHost),
                  style: TextButton.styleFrom(
                    foregroundColor: context.colors.danger,
                    minimumSize: const Size(
                      kMinInteractiveDimension,
                      kMinInteractiveDimension,
                    ),
                  ),
                  icon: const Icon(Icons.delete_outline, size: 18),
                  label: Text(label),
                ),
              ),
            ),
        ],
      ),
    );
  }
}
