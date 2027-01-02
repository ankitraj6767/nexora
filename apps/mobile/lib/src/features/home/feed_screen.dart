import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/post.dart';
import '../../models/feed.dart';
import '../../core/api_exception.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/brand.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/impression_tracker.dart';
import '../../widgets/paged_list.dart';
import '../../widgets/states.dart';
import '../stories/story_tray.dart';
import 'home_shell.dart';
import 'post_card.dart';

/// The home surface: four feeds behind a tab bar.
///
/// They are genuinely different answers and the UI says so. Home is **ranked**; Following, Friends and
/// Communities (`GET /feed/communities` — posts from communities the viewer belongs to) are **strictly
/// chronological and never reordered**. Presenting all three as one "feed" would
/// hide the only control a user has over what they see.
class FeedScreen extends StatefulWidget {
  const FeedScreen({super.key, this.impressionNow});

  @visibleForTesting
  final Duration Function()? impressionNow;

  @override
  State<FeedScreen> createState() => _FeedScreenState();
}

class _FeedScreenState extends State<FeedScreen> {
  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    return DefaultTabController(
      length: 5,
      child: Scaffold(
        appBar: AppBar(
          title: Text(
            Brand.name,
            style: TextStyle(
              fontWeight: FontWeight.w700,
              color: colors.accent,
              fontSize: 20,
            ),
          ),
          actions: [
            IconButton(
              onPressed: () => context.push('/search'),
              icon: const Icon(Icons.search),
              tooltip: l10n.emptySearchTitle(Brand.name),
            ),
            IconButton(
              onPressed: () => context.push('/saved'),
              icon: const Icon(Icons.bookmark_border),
              tooltip: l10n.savedScreenTitle,
            ),
            // Notifications live here since they left the tab bar (brief §41); the badge is shared with
            // the shell through Services.badges.
            const NotificationBell(),
          ],
          bottom: TabBar(
            // Five feeds do not fit a phone's width at a readable size; scrolling keeps each label whole.
            isScrollable: true,
            tabAlignment: TabAlignment.start,
            tabs: [
              Tab(text: l10n.feedForYou),
              Tab(text: l10n.feedFollowing),
              Tab(text: l10n.feedFriends),
              Tab(text: l10n.feedCommunities),
              Tab(text: l10n.feedDiscoverTab),
            ],
          ),
        ),
        body: Column(
          children: [
            const OutboxBanner(),
            Expanded(
              child: TabBarView(
                children: [
                  _FeedList(
                    kind: _FeedKind.home,
                    showTray: true,
                    impressionNow: widget.impressionNow,
                  ),
                  _FeedList(
                    kind: _FeedKind.following,
                    impressionNow: widget.impressionNow,
                  ),
                  _FeedList(
                    kind: _FeedKind.friends,
                    impressionNow: widget.impressionNow,
                  ),
                  _FeedList(
                    kind: _FeedKind.communities,
                    impressionNow: widget.impressionNow,
                  ),
                  _FeedList(
                    kind: _FeedKind.discover,
                    impressionNow: widget.impressionNow,
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

enum _FeedKind { home, following, friends, communities, discover }

/// Shows what the outbox is holding.
///
/// Without this a post composed offline is invisible: it is not in the feed, because it has not been
/// created, and the composer has closed. The user's reasonable conclusion would be that it was lost —
/// which is the exact anxiety the queue exists to remove, so the queue has to be visible.
class OutboxBanner extends StatelessWidget {
  const OutboxBanner({super.key});

  @override
  Widget build(BuildContext context) {
    final services = NexoraScope.of(context);
    final outbox = services.outbox;
    final l10n = L10n.of(context);

    return StreamBuilder<void>(
      stream: services.api.credentialEpochChanges,
      builder: (context, _) => ListenableBuilder(
        listenable: Listenable.merge([outbox, services.session]),
        builder: (context, _) {
          final review = outbox.reviewedPosts.isEmpty
              ? null
              : NoticeBanner(
                  message: l10n.outboxPostReviewRequired,
                  icon: Icons.info_outline,
                  tone: NoticeTone.warning,
                  actionLabel: l10n.composerReviewPosts,
                  onAction: () => _review(context, services),
                );
          Widget withReview(Widget other) =>
              review == null ? other : Column(children: [review, other]);
          if (outbox.pendingCount == 0 && outbox.failed.isEmpty) {
            return review ?? const SizedBox.shrink();
          }

          if (outbox.failed.isNotEmpty) {
            return withReview(
              NoticeBanner(
                message: outbox.failed.length == 1
                    ? l10n.outboxFailedOne(
                        outbox.failed.first.lastError ?? l10n.stateErrorGeneric,
                      )
                    : l10n.outboxFailedMany(outbox.failed.length),
                icon: Icons.error_outline,
                tone: NoticeTone.danger,
                actionLabel: l10n.outboxDismiss,
                onAction: () => outbox.failed.clear(),
              ),
            );
          }

          return withReview(
            NoticeBanner(
              message: outbox.isDraining
                  ? l10n.outboxSending
                  : l10n.outboxWaiting(outbox.pendingCount),
              icon: outbox.isDraining
                  ? Icons.sync
                  : Icons.schedule_send_outlined,
              actionLabel: outbox.isDraining ? null : l10n.outboxSendNow,
              onAction: outbox.isDraining ? null : outbox.drain,
            ),
          );
        },
      ),
    );
  }

  void _review(BuildContext context, Services services) {
    final owner = services.session.profileCacheOwner;
    final epoch = services.api.credentialEpoch;
    bool current() =>
        owner != null &&
        owner == services.session.profileCacheOwner &&
        epoch == services.api.credentialEpoch &&
        services.session.isValidated &&
        services.api.hasSession;
    if (!current()) return;
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (context) => StreamBuilder<void>(
        stream: services.api.credentialEpochChanges,
        builder: (context, _) => ListenableBuilder(
          listenable: Listenable.merge([services.session, services.outbox]),
          builder: (context, _) {
            final l10n = L10n.of(context);
            if (!current()) {
              return SafeArea(
                child: Padding(
                  padding: const EdgeInsets.all(Space.x16),
                  child: Text(l10n.deleteAccountScreenSessionChanged),
                ),
              );
            }
            return SafeArea(
              child: ListView(
                shrinkWrap: true,
                padding: const EdgeInsets.all(Space.x16),
                children: [
                  Text(l10n.outboxPostReviewRequired),
                  for (final entry in services.outbox.reviewedPosts)
                    ListTile(
                      title: Text(entry.body),
                      subtitle: entry.lastError == null
                          ? null
                          : Text(entry.lastError!),
                      trailing: Wrap(
                        children: [
                          TextButton(
                            onPressed: () {
                              if (!current()) return;
                              final router = GoRouter.of(context);
                              Navigator.of(context).pop();
                              router.push(
                                entry.communityId == null
                                    ? '/me'
                                    : '/c/${Uri.encodeComponent(entry.communityId!)}',
                              );
                            },
                            child: Text(l10n.composerReviewPosts),
                          ),
                          TextButton(
                            onPressed: () async {
                              if (!current()) return;
                              final ok = await confirmDestructive(
                                context,
                                title: l10n.outboxDismiss,
                                message: l10n.outboxPostReviewRequired,
                                confirmLabel: l10n.outboxDismiss,
                              );
                              if (!ok || !context.mounted || !current()) return;
                              await services.outbox.discardReviewedPost(entry);
                            },
                            child: Text(l10n.outboxDismiss),
                          ),
                        ],
                      ),
                    ),
                ],
              ),
            );
          },
        ),
      ),
    );
  }
}

class _FeedList extends StatefulWidget {
  const _FeedList({
    required this.kind,
    this.showTray = false,
    this.impressionNow,
  });
  final Duration Function()? impressionNow;

  final _FeedKind kind;
  final bool showTray;

  @override
  State<_FeedList> createState() => _FeedListState();
}

class _FeedListState extends State<_FeedList>
    with AutomaticKeepAliveClientMixin {
  var _listKey = GlobalKey<PagedListViewState<Post>>();
  late final Services _services;
  String? _owner;
  late int _epoch, _session;
  int _generation = 0, _read = 0;
  ValueNotifier<bool> _retired = ValueNotifier(false);
  final List<ValueNotifier<bool>> _oldSignals = [];
  StreamSubscription<void>? _credentials;
  Timer? _impressionTimer;
  final Set<String> _pending = {};
  int? _pendingConsent;
  RankedHomeContinuation? _homeContinuation;
  int? _homeWindowVersion;
  final _homeIds = <String>{};
  final _homeConsumedTokens = <String>{};
  final _chronologicalIds = <String>{};
  final _chronologicalConsumedTokens = <String>{};
  String? _feedKind;
  int? _rankerVersion;
  FeedImpressionBatcher? _batcher;
  TabController? _tab;
  bool _foreground = true;
  bool _surfaceVisible = true;
  bool _scopeRemountPending = false;
  late final AppLifecycleListener _lifecycle;

  String? get _actor =>
      _services.api.hasSession &&
          _services.session.isValidated &&
          _services.session.status == AuthStatus.signedIn
      ? _services.session.profileCacheOwner
      : null;

  bool _current(String? owner, int epoch, int session, int generation) =>
      mounted &&
      owner != null &&
      owner == _owner &&
      owner == _actor &&
      epoch == _epoch &&
      epoch == _services.api.credentialEpoch &&
      session == _session &&
      session == _services.api.sessionGeneration &&
      generation == _generation;

  bool get _activeTab =>
      _foreground &&
      _tab?.index == widget.kind.index &&
      _tab?.indexIsChanging != true &&
      (_tab?.offset.abs() ?? 1) < 0.01;

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _actor;
    _epoch = _services.api.credentialEpoch;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_scopeChanged);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _scopeChanged(),
    );
    _lifecycle = AppLifecycleListener(
      onHide: () {
        _foreground = false;
        _visibilityChanged();
      },
      onShow: () {
        _foreground = true;
        _visibilityChanged();
      },
      onPause: () {
        _foreground = false;
        _visibilityChanged();
      },
      onResume: () {
        _foreground = true;
        _visibilityChanged();
      },
    );
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final visible =
        TickerMode.valuesOf(context).enabled &&
        (ModalRoute.isCurrentOf(context) ?? true);
    final changed = visible != _surfaceVisible;
    _surfaceVisible = visible;
    final next = DefaultTabController.maybeOf(context);
    if (next != _tab) {
      _tab?.removeListener(_visibilityChanged);
      _tab?.animation?.removeListener(_visibilityChanged);
      _tab = next;
      _tab?.addListener(_visibilityChanged);
      _tab?.animation?.addListener(_visibilityChanged);
      _visibilityChanged();
    } else if (changed) {
      _visibilityChanged();
    }
  }

  void _visibilityChanged() {
    if (_activeTab && _surfaceVisible) {
      _batcher?.resume();
      if (_scopeRemountPending) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted &&
              _scopeRemountPending &&
              _activeTab &&
              _surfaceVisible) {
            setState(() {});
          }
        });
      }
    } else {
      _batcher?.pause();
    }
  }

  void _clearMeasurements() {
    _impressionTimer?.cancel();
    _impressionTimer = null;
    _pending.clear();
    _pendingConsent = null;
    _batcher?.retire();
    _batcher = null;
    _feedKind = null;
    _rankerVersion = null;
  }

  void _scopeChanged() {
    if (!mounted) return;
    final owner = _actor,
        epoch = _services.api.credentialEpoch,
        session = _services.api.sessionGeneration;
    if (owner == _owner && epoch == _epoch && session == _session) return;
    _clearMeasurements();
    _retired.value = true;
    setState(() {
      _oldSignals.add(_retired);
      _retired = ValueNotifier(false);
      _owner = owner;
      _epoch = epoch;
      _session = session;
      _generation++;
      _read++;
      _scopeRemountPending = true;
      _homeContinuation = null;
      _homeWindowVersion = null;
      _homeIds.clear();
      _homeConsumedTokens.clear();
      _chronologicalIds.clear();
      _chronologicalConsumedTokens.clear();
      _listKey = GlobalKey<PagedListViewState<Post>>();
    });
  }

  @override
  void dispose() {
    _services.session.removeListener(_scopeChanged);
    _credentials?.cancel();
    _tab?.removeListener(_visibilityChanged);
    _tab?.animation?.removeListener(_visibilityChanged);
    _lifecycle.dispose();
    _clearMeasurements();
    _retired.value = true;
    _retired.dispose();
    for (final signal in _oldSignals) {
      signal.dispose();
    }
    super.dispose();
  }

  ChronologicalFeedKind? get _chronologicalKind => switch (widget.kind) {
    _FeedKind.following => ChronologicalFeedKind.following,
    _FeedKind.friends => ChronologicalFeedKind.friends,
    _ => null,
  };

  Future<PageResult<Post>> _load(Object? cursor) async {
    final owner = _owner,
        epoch = _epoch,
        session = _session,
        generation = _generation;
    final read = ++_read;
    if (!_current(owner, epoch, session, generation)) {
      throw StateError('Feed scope unavailable');
    }
    final isHome = widget.kind == _FeedKind.home;
    final chronologicalKind = _chronologicalKind;
    if (isHome && cursor != null && cursor is! HomeFeedCursor) {
      throw const FormatException('Invalid Home continuation type');
    }
    final home = isHome
        ? await _services.feed.homeWindow(
            cursor: cursor as HomeFeedCursor?,
            scopeCurrent: () =>
                _current(owner, epoch, session, generation) && read == _read,
          )
        : null;
    if (chronologicalKind != null &&
        cursor != null &&
        (cursor is! ChronologicalFeedCursor ||
            cursor.kind != chronologicalKind)) {
      throw const FormatException(
        'Invalid chronological feed continuation type',
      );
    }
    final chronological = chronologicalKind == null
        ? null
        : await _services.feed.chronologicalWindow(
            chronologicalKind,
            cursor: cursor as ChronologicalFeedCursor?,
            scopeCurrent: () =>
                _current(owner, epoch, session, generation) && read == _read,
          );
    final before = cursor is DateTime ? cursor : null;
    final page =
        home?.page ??
        chronological?.page ??
        switch (widget.kind) {
          _FeedKind.home => throw StateError('Home page unavailable'),
          _FeedKind.following || _FeedKind.friends =>
            throw const FormatException('Chronological feed page unavailable'),
          _FeedKind.communities => await _services.feed.communities(
            before: before,
          ),
          _FeedKind.discover => await _services.feed.discover(before: before),
        };
    if (!_current(owner, epoch, session, generation) || read != _read) {
      throw StateError('Feed scope retired');
    }
    if (home != null) {
      final ranked = home.rankedContinuation;
      if (cursor is RankedHomeCursor) {
        final next = home.cursor;
        if (ranked == null ||
            page.rankingVersion != _homeWindowVersion ||
            page.items.any((post) => _homeIds.contains(post.id)) ||
            (next is RankedHomeCursor &&
                _homeConsumedTokens.contains(next.token))) {
          throw const FormatException('Inconsistent ranked Home continuation');
        }
        _homeConsumedTokens.add(cursor.token);
      } else if (cursor == null) {
        _homeIds.clear();
        _homeConsumedTokens.clear();
        _homeWindowVersion = ranked == null ? null : page.rankingVersion;
      }
      if (ranked != null) _homeIds.addAll(page.items.map((post) => post.id));
      if (_homeContinuation != ranked) {
        setState(() => _homeContinuation = ranked);
      }
    }
    if (chronological != null) {
      if (cursor is ChronologicalFeedCursor) {
        final next = chronological.cursor;
        if (page.items.any((post) => _chronologicalIds.contains(post.id)) ||
            (next != null &&
                _chronologicalConsumedTokens.contains(next.token))) {
          throw const FormatException(
            'Inconsistent chronological feed continuation',
          );
        }
        _chronologicalConsumedTokens.add(cursor.token);
      } else {
        _chronologicalIds.clear();
        _chronologicalConsumedTokens.clear();
      }
      _chronologicalIds.addAll(page.items.map((post) => post.id));
    }
    if (cursor != null &&
        (!page.metadataConfirmed ||
            page.kind != _feedKind ||
            page.rankingVersion != _rankerVersion)) {
      // Do not relabel earlier rows with a later page's metadata. Resume
      // measurements only after a new confirmed first-page cursor chain.
      _clearMeasurements();
    } else if (cursor == null && !page.metadataConfirmed) {
      _clearMeasurements();
    } else if (cursor == null &&
        (_batcher == null ||
            page.kind != _feedKind ||
            page.rankingVersion != _rankerVersion)) {
      _clearMeasurements();
      _feedKind = page.kind;
      _rankerVersion = page.rankingVersion;
      _batcher = FeedImpressionBatcher(
        analytics: _services.analytics,
        now: widget.impressionNow,
        feedKind: () => page.kind,
        rankerVersion: () => page.rankingVersion,
        isCurrent: () => _current(owner, epoch, session, generation),
        onQualified: (id, consent) =>
            _scheduleImpression(id, consent, owner, epoch, session, generation),
      );
      _visibilityChanged();
    }
    return PageResult(
      page.items,
      nextCursor: home != null
          ? home.cursor
          : chronological != null
          ? chronological.cursor
          : page.nextCursor,
    );
  }

  /// Schedule only measured visible dwell, never merely fetched rows.
  void _scheduleImpression(
    String id,
    int consent,
    String? owner,
    int epoch,
    int session,
    int generation,
  ) {
    bool permitted() =>
        _current(owner, epoch, session, generation) &&
        _services.analytics.mayCollectFeedTelemetry &&
        _services.analytics.feedTelemetryEpoch == consent;
    if (!permitted()) return;
    if (_pendingConsent != consent) {
      _pending.clear();
      _pendingConsent = consent;
    }
    _pending.add(id);
    _impressionTimer?.cancel();
    _impressionTimer = Timer(const Duration(seconds: 2), () async {
      if (_pendingConsent != consent) return;
      final fresh = _pending.toList(growable: false);
      _pending.clear();
      if (!permitted()) return;
      for (var start = 0; start < fresh.length; start += 200) {
        if (!permitted()) return;
        final end = start + 200 < fresh.length ? start + 200 : fresh.length;
        await _services.feed.recordImpressions(fresh.sublist(start, end));
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final l10n = L10n.of(context);
    final owner = _owner,
        epoch = _epoch,
        session = _session,
        generation = _generation,
        signal = _retired,
        key = _listKey;
    bool current() => _current(owner, epoch, session, generation);
    if (!current()) return const SizedBox.shrink();
    // Retire the old projection immediately, but do not request a fresh
    // private feed or story tray from a covered/kept-alive tab. Its next
    // actual visit mounts the new scope instead.
    if (_scopeRemountPending && (!_surfaceVisible || !_activeTab)) {
      return const SizedBox.shrink();
    }
    _scopeRemountPending = false;
    return PagedListView<Post>(
      key: key,
      loader: (cursor) {
        if (!current()) throw StateError('Feed scope retired');
        return _load(cursor);
      },
      header: widget.showTray ? const StoryTray() : null,
      emptyTitle: switch (_homeContinuation) {
        RankedHomeContinuation.retainedLimit => l10n.feedHomeWindowLimitTitle,
        RankedHomeContinuation.exhausted => l10n.feedHomeWindowEmptyTitle,
        _ => l10n.emptyFeedTitle,
      },
      emptyMessage: switch (widget.kind) {
        _FeedKind.home => switch (_homeContinuation) {
          RankedHomeContinuation.retainedLimit => l10n.feedHomeWindowLimitBody,
          RankedHomeContinuation.exhausted => l10n.feedHomeWindowEnd,
          _ => l10n.emptyFeedBody,
        },
        _FeedKind.following => l10n.feedFollowingEmpty,
        _FeedKind.friends => l10n.feedFriendsEmpty,
        _FeedKind.communities => l10n.feedCommunitiesEmpty,
        _FeedKind.discover => l10n.feedDiscoverEmpty,
      },
      emptyIcon: Icons.dynamic_feed_outlined,
      emptyAction: widget.kind == _FeedKind.communities
          ? FilledButton(
              onPressed: () => context.push('/communities'),
              child: Text(l10n.feedCommunitiesBrowse),
            )
          : FilledButton(
              onPressed: () => context.push('/discover'),
              child: Text(l10n.navDiscover),
            ),
      endLabel: switch (_homeContinuation) {
        RankedHomeContinuation.retainedLimit => l10n.feedHomeWindowLimitBody,
        RankedHomeContinuation.exhausted => l10n.feedHomeWindowEnd,
        _ => l10n.feedCaughtUp,
      },
      restartPageOnError:
          widget.kind == _FeedKind.home || _chronologicalKind != null
          ? (error) =>
                (_chronologicalKind != null || _homeContinuation != null) &&
                error is ApiException &&
                error.status == 400 &&
                error.code == 'INVALID_CURSOR'
          : null,
      restartPageLabel: l10n.feedHomeReloadWindow,
      emptyContinuationLabel: l10n.ownListLoadMore,
      itemBuilder: (context, post, index) {
        if (!current()) return const SizedBox.shrink();
        final card = PostCard(
          key: ValueKey(post.id),
          post: post,
          privateScopeCurrent: current,
          privateScopeRetired: signal,
          onChanged: () {},
          onRemoved: () {
            if (current()) {
              key.currentState?.removeWhere((item) => item.id == post.id);
            }
          },
          onEdited: (updated) {
            if (current()) {
              key.currentState?.replaceWhere(
                (item) => item.id == updated.id,
                updated,
              );
            }
          },
        );
        final batcher = _batcher;
        return batcher == null
            ? card
            : ViewportImpression(
                key: ValueKey(post.id),
                batcher: batcher,
                postId: post.id,
                position: index,
                mediaVisible: post.media.isNotEmpty,
                child: card,
              );
      },
    );
  }
}

/// A compact row of shortcuts under the feed's app bar, for the surfaces that have no tab of their own.
class FeedShortcuts extends StatelessWidget {
  const FeedShortcuts({super.key});

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    return Container(
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      padding: const EdgeInsets.symmetric(
        horizontal: Space.x12,
        vertical: Space.x8,
      ),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: [
            _Shortcut(
              icon: Icons.play_circle_outline,
              label: l10n.reelsTitle,
              route: '/reels',
            ),
            _Shortcut(
              icon: Icons.groups_outlined,
              label: l10n.communitiesTitle,
              route: '/communities',
            ),
            _Shortcut(
              icon: Icons.event_outlined,
              label: l10n.eventsTitle,
              route: '/events',
            ),
            _Shortcut(
              icon: Icons.flag_outlined,
              label: l10n.pagesTitle,
              route: '/pages',
            ),
          ],
        ),
      ),
    );
  }
}

class _Shortcut extends StatelessWidget {
  const _Shortcut({
    required this.icon,
    required this.label,
    required this.route,
  });

  final IconData icon;
  final String label;
  final String route;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return Padding(
      padding: const EdgeInsetsDirectional.only(end: Space.x8),
      child: ActionChip(
        avatar: Icon(icon, size: 16, color: colors.accentText),
        label: Text(label),
        onPressed: () => context.push(route),
        side: BorderSide(color: colors.border),
        backgroundColor: colors.surface,
      ),
    );
  }
}
