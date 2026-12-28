import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/post.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../services/post_service.dart';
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

typedef _HashtagScope = ({String owner, int session, int epoch, String tag});

class _HashtagScreenState extends State<HashtagScreen> {
  GlobalKey<PagedListViewState<Post>> _listKey = GlobalKey();
  ValueNotifier<bool> _retired = ValueNotifier(false);
  final _retiredSignals = <ValueNotifier<bool>>[];
  late final Services _services;
  StreamSubscription<void>? _epochChanges;
  _HashtagScope? _scope;
  int _generation = 0, _summaryRead = 0, _listRead = 0;
  Object? _timelineDenied;
  bool _summaryLoading = false;
  HashtagSummary? _summary;
  bool? _following;
  bool _followBusy = false;
  bool _summaryFailed = false;

  String get _tag => PostService.canonicalHashtag(widget.tag) ?? '';

  _HashtagScope? _readScope() {
    final owner = _services.session.profileCacheOwner, tag = _tag;
    if (tag.isEmpty ||
        owner == null ||
        !_services.api.hasSession ||
        !_services.session.isValidated ||
        _services.session.status != AuthStatus.signedIn) {
      return null;
    }
    return (
      owner: owner,
      session: _services.api.sessionGeneration,
      epoch: _services.api.credentialEpoch,
      tag: tag,
    );
  }

  bool _current(_HashtagScope scope, int generation) =>
      mounted &&
      _scope == scope &&
      _readScope() == scope &&
      _generation == generation;

  void _resetList() {
    _retired.value = true;
    _retiredSignals.add(_retired);
    _retired = ValueNotifier(false);
    _listKey = GlobalKey();
    _listRead++;
  }

  void _syncScope() {
    if (!mounted) return;
    final scope = _readScope();
    if (scope == _scope) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) ScaffoldMessenger.maybeOf(context)?.hideCurrentSnackBar();
    });
    setState(() {
      _scope = scope;
      _generation++;
      _summaryRead++;
      _resetList();
      _timelineDenied = null;
      _summary = null;
      _following = null;
      _summaryLoading = _followBusy = _summaryFailed = false;
    });
    if (scope != null) _loadSummary();
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scope = _readScope();
    _services.session.addListener(_syncScope);
    _epochChanges = _services.api.credentialEpochChanges.listen(
      (_) => _syncScope(),
    );
    if (_scope != null) _loadSummary();
  }

  @override
  void didUpdateWidget(covariant HashtagScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    _syncScope();
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncScope);
    unawaited(_epochChanges?.cancel());
    _retired.value = true;
    _retired.dispose();
    for (final signal in _retiredSignals) {
      signal.dispose();
    }
    super.dispose();
  }

  bool _denied(Object e) =>
      e is ApiException && (e.isForbidden || e.isNotFound);

  void _retireTimeline(Object e) {
    setState(() {
      _timelineDenied = e;
      _summaryRead++;
      _summaryLoading = false;
      _resetList();
      _summary = null;
      _following = null;
      _summaryFailed = true;
    });
  }

  Future<void> _loadSummary() async {
    final scope = _scope, generation = _generation;
    if (scope == null ||
        !_current(scope, generation) ||
        _summaryLoading ||
        _followBusy) {
      return;
    }
    final read = ++_summaryRead;
    setState(() {
      _summaryLoading = true;
      _summaryFailed = false;
      _summary = null;
      _following = null;
    });
    try {
      final summary = await _services.posts.hashtag(scope.tag);
      if (!_current(scope, generation) || read != _summaryRead) return;
      setState(() {
        _summary = summary;
        _following = summary.following;
      });
    } catch (e) {
      if (!_current(scope, generation) || read != _summaryRead) return;
      if (_denied(e)) _retireTimeline(e);
      setState(() => _summaryFailed = true);
    } finally {
      if (_current(scope, generation) && read == _summaryRead) {
        setState(() => _summaryLoading = false);
      }
    }
  }

  Future<void> _retryDenied() async {
    final scope = _scope, generation = _generation;
    if (scope == null || !_current(scope, generation)) return;
    setState(() {
      _timelineDenied = null;
      _resetList();
    });
    await _loadSummary();
  }

  Future<void> _toggleFollow() async {
    final scope = _scope, generation = _generation, wasFollowing = _following;
    if (scope == null ||
        !_current(scope, generation) ||
        _followBusy ||
        _summaryLoading ||
        wasFollowing == null ||
        _summaryFailed ||
        _timelineDenied != null) {
      return;
    }
    final l10n = L10n.of(context);
    setState(() => _followBusy = true);
    try {
      final following = wasFollowing
          ? await _services.posts.unfollowHashtag(scope.tag)
          : await _services.posts.followHashtag(scope.tag);
      if (!mounted || !_current(scope, generation)) return;
      setState(() => _following = following);
      showMessage(
        context,
        following
            ? l10n.hashtagFollowed(scope.tag)
            : l10n.hashtagUnfollowed(scope.tag),
      );
    } catch (error) {
      if (!mounted || !_current(scope, generation)) return;
      if (_denied(error)) {
        _retireTimeline(error);
      } else if (!(error is ApiException &&
          error.status == 422 &&
          error.code == 'UNPROCESSABLE')) {
        setState(() {
          _following = null;
          _summaryFailed = true;
        });
      }
      showMessage(context, describeError(error), isError: true);
    } finally {
      if (_current(scope, generation)) setState(() => _followBusy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context), scope = _scope, generation = _generation;
    final signal = _retired;
    bool current() =>
        scope != null &&
        _current(scope, generation) &&
        identical(signal, _retired) &&
        _timelineDenied == null;
    return Scaffold(
      appBar: AppBar(title: Text('#${_tag.isEmpty ? widget.tag : _tag}')),
      body: scope == null || !_current(scope, generation)
          ? ErrorStateView(error: const FormatException())
          : _timelineDenied != null
          ? ErrorStateView(error: _timelineDenied!, onRetry: _retryDenied)
          : PagedListView<Post>(
              key: _listKey,
              loader: (cursor) async {
                if (!current() || (cursor != null && cursor is! String)) {
                  throw const FormatException('Hashtag scope retired');
                }
                final read = cursor == null ? ++_listRead : _listRead;
                try {
                  final page = await _services.posts.hashtagPosts(
                    scope.tag,
                    cursor: cursor as String?,
                  );
                  if (!current() || read != _listRead) {
                    throw const FormatException('Hashtag scope retired');
                  }
                  return PageResult(page.items, nextCursor: page.nextCursor);
                } catch (e) {
                  if (current() && read == _listRead && _denied(e)) {
                    _retireTimeline(e);
                  }
                  rethrow;
                }
              },
              header: _header(context),
              emptyTitle: l10n.hashtagEmptyTitle(scope.tag),
              emptyMessage: l10n.hashtagEmptyBody,
              emptyIcon: Icons.tag,
              emptyContinuationLabel: l10n.ownListLoadMore,
              restartPageOnError: (e) =>
                  e is ApiException &&
                  e.status == 400 &&
                  e.code == 'INVALID_CURSOR',
              restartPageLabel: l10n.hashtagReloadPosts,
              emptyAction: FilledButton(
                onPressed: () {
                  if (current()) context.push('/compose');
                },
                style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
                child: Text(l10n.actionPost),
              ),
              itemBuilder: (context, post, index) {
                final read = _listRead;
                bool selected() => current() && read == _listRead;
                return PostCard(
                  post: post,
                  privateScopeCurrent: selected,
                  privateScopeRetired: signal,
                  onChanged: () {},
                  onRemoved: () {
                    if (selected()) {
                      _listKey.currentState?.removeWhere(
                        (item) => item.id == post.id,
                      );
                    }
                  },
                  onEdited: (updated) {
                    if (selected()) {
                      _listKey.currentState?.replaceWhere(
                        (item) => item.id == updated.id,
                        updated,
                      );
                    }
                  },
                );
              },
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
    final waiting = _summaryLoading;
    final String subtitle;
    if (_summaryFailed) {
      subtitle = l10n.hashtagFollowUnknown;
    } else if (summary != null && summary.postCount > 0) {
      subtitle =
          '${l10n.hashtagPostCount(summary.postCount)} · ${l10n.hashtagFollowExplainer}';
    } else {
      subtitle = l10n.hashtagFollowExplainer;
    }
    return Container(
      decoration: BoxDecoration(
        color: colors.surface,
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      padding: const EdgeInsetsDirectional.fromSTEB(
        Space.x16,
        Space.x12,
        Space.x16,
        Space.x12,
      ),
      child: Row(
        children: [
          Container(
            width: 48,
            height: 48,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: colors.accentSubtle,
              shape: BoxShape.circle,
            ),
            child: Icon(Icons.tag, color: colors.accentText),
          ),
          const SizedBox(width: Space.x12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Semantics(
                  header: true,
                  child: Text(
                    '#${summary?.tag ?? _tag}',
                    style: const TextStyle(
                      fontWeight: FontWeight.w700,
                      fontSize: 18,
                    ),
                    overflow: TextOverflow.ellipsis,
                  ),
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
          if (_summaryFailed)
            IconButton(
              key: const Key('hashtag-retry-summary'),
              onPressed: _loadSummary,
              tooltip: l10n.actionRetry,
              icon: const Icon(Icons.refresh),
            ),
          Semantics(
            button: true,
            toggled: following,
            label: following == true
                ? l10n.hashtagUnfollowLabel(_tag)
                : l10n.hashtagFollowLabel(_tag),
            excludeSemantics: true,
            child: following == true
                ? OutlinedButton(
                    key: const Key('hashtag-follow'),
                    onPressed: _followBusy || _summaryLoading || _summaryFailed
                        ? null
                        : _toggleFollow,
                    style: OutlinedButton.styleFrom(
                      minimumSize: const Size(88, 48),
                    ),
                    child: _followBusy ? const _Spinner() : Text(label),
                  )
                : FilledButton(
                    key: const Key('hashtag-follow'),
                    onPressed:
                        _followBusy ||
                            waiting ||
                            following == null ||
                            _summaryFailed
                        ? null
                        : _toggleFollow,
                    style: FilledButton.styleFrom(
                      minimumSize: const Size(88, 48),
                    ),
                    child: _followBusy || waiting
                        ? const _Spinner()
                        : Text(label),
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
  Widget build(BuildContext context) => const SizedBox(
    width: 16,
    height: 16,
    child: CircularProgressIndicator(strokeWidth: 2),
  );
}
