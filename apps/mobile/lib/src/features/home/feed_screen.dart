import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/post.dart';
import '../../services/services.dart';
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
  const FeedScreen({super.key});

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
            style: TextStyle(fontWeight: FontWeight.w700, color: colors.accent, fontSize: 20),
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
            const Expanded(
              child: TabBarView(
                children: [
                  _FeedList(kind: _FeedKind.home, showTray: true),
                  _FeedList(kind: _FeedKind.following),
                  _FeedList(kind: _FeedKind.friends),
                  _FeedList(kind: _FeedKind.communities),
                  _FeedList(kind: _FeedKind.discover),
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

    return StreamBuilder<void>(stream: services.api.credentialEpochChanges,
      builder: (context, _) => ListenableBuilder(
      listenable: Listenable.merge([outbox, services.session]),
      builder: (context, _) {
        final review = outbox.reviewedPosts.isEmpty ? null : NoticeBanner(
            message: l10n.outboxPostReviewRequired,
            icon: Icons.info_outline, tone: NoticeTone.warning,
            actionLabel: l10n.composerReviewPosts,
            onAction: () => _review(context, services),
          );
        Widget withReview(Widget other) => review == null ? other : Column(children: [review, other]);
        if (outbox.pendingCount == 0 && outbox.failed.isEmpty) {
          return review ?? const SizedBox.shrink();
        }

        if (outbox.failed.isNotEmpty) {
          return withReview(NoticeBanner(
            message: outbox.failed.length == 1
                ? l10n.outboxFailedOne(outbox.failed.first.lastError ?? l10n.stateErrorGeneric)
                : l10n.outboxFailedMany(outbox.failed.length),
            icon: Icons.error_outline,
            tone: NoticeTone.danger,
            actionLabel: l10n.outboxDismiss,
            onAction: () => outbox.failed.clear(),
          ));
        }

        return withReview(NoticeBanner(
          message: outbox.isDraining ? l10n.outboxSending : l10n.outboxWaiting(outbox.pendingCount),
          icon: outbox.isDraining ? Icons.sync : Icons.schedule_send_outlined,
          actionLabel: outbox.isDraining ? null : l10n.outboxSendNow,
          onAction: outbox.isDraining ? null : outbox.drain,
        ));
      },
    ));
  }

  void _review(BuildContext context, Services services) {
    final owner = services.session.profileCacheOwner;
    final epoch = services.api.credentialEpoch;
    bool current() => owner != null && owner == services.session.profileCacheOwner &&
        epoch == services.api.credentialEpoch && services.session.isValidated && services.api.hasSession;
    if (!current()) return;
    showModalBottomSheet<void>(context: context, isScrollControlled: true,
      builder: (context) => StreamBuilder<void>(stream: services.api.credentialEpochChanges,
        builder: (context, _) => ListenableBuilder(listenable: Listenable.merge([services.session,services.outbox]),
          builder: (context, _) {
            final l10n = L10n.of(context);
            if (!current()) {
              return SafeArea(child: Padding(padding: const EdgeInsets.all(Space.x16),
                child: Text(l10n.deleteAccountScreenSessionChanged)));
            }
            return SafeArea(child: ListView(shrinkWrap: true, padding: const EdgeInsets.all(Space.x16), children: [
              Text(l10n.outboxPostReviewRequired),
              for (final entry in services.outbox.reviewedPosts)
                ListTile(title: Text(entry.body),
                  subtitle: entry.lastError == null ? null : Text(entry.lastError!),
                  trailing: Wrap(children: [TextButton(onPressed: () {
                    if (!current()) return;
                    final router = GoRouter.of(context);
                    Navigator.of(context).pop();
                    router.push(entry.communityId == null ? '/me' : '/c/${Uri.encodeComponent(entry.communityId!)}');
                  }, child: Text(l10n.composerReviewPosts)),
                  TextButton(onPressed: () async {
                    if (!current()) return;
                    final ok = await confirmDestructive(context, title: l10n.outboxDismiss,
                        message: l10n.outboxPostReviewRequired, confirmLabel: l10n.outboxDismiss);
                    if (!ok || !context.mounted || !current()) return;
                    await services.outbox.discardReviewedPost(entry);
                  }, child: Text(l10n.outboxDismiss))])),
            ]));
          },
        ),
      ),
    );
  }
}

class _FeedList extends StatefulWidget {
  const _FeedList({required this.kind, this.showTray = false});

  final _FeedKind kind;
  final bool showTray;

  @override
  State<_FeedList> createState() => _FeedListState();
}

class _FeedListState extends State<_FeedList> with AutomaticKeepAliveClientMixin {
  final _listKey = GlobalKey<PagedListViewState<Post>>();

  /// Post ids seen this session, so an impression is reported once rather than on every rebuild.
  final Set<String> _reported = <String>{};
  Timer? _impressionTimer;

  /// What analytics calls this feed, from the server's own `kind` and ranker version once a page has loaded.
  String _feedKind = 'HOME';
  int _rankerVersion = 0;
  FeedImpressionBatcher? _batcher;
  late final AppLifecycleListener _lifecycle;

  FeedImpressionBatcher get _impressions => _batcher ??= FeedImpressionBatcher(
        analytics: NexoraScope.of(context).analytics,
        feedKind: () => _feedKind,
        rankerVersion: () => _rankerVersion,
      );

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    // A backgrounded feed is not being read: visible cards stop accruing dwell and the batch goes out.
    _lifecycle = AppLifecycleListener(
      onHide: () => _batcher?.pause(),
      onShow: () => _batcher?.resume(),
    );
  }

  @override
  void dispose() {
    _impressionTimer?.cancel();
    _lifecycle.dispose();
    _batcher?.flush();
    super.dispose();
  }

  Future<PageResult<Post>> _load(Object? cursor) async {
    final services = NexoraScope.of(context);
    final before = cursor is DateTime ? cursor : null;
    // A prior feed page is not authority to read a post's current audience,
    // block state or membership. Let the existing offline/error UI offer Retry.
    final page = switch (widget.kind) {
      _FeedKind.home => await services.feed.home(before: before),
      _FeedKind.following => await services.feed.following(before: before),
      _FeedKind.friends => await services.feed.friends(before: before),
      _FeedKind.communities => await services.feed.communities(before: before),
      _FeedKind.discover => await services.feed.discover(before: before),
    };
    _scheduleImpressions(page.items);
    _feedKind = page.kind;
    _rankerVersion = page.rankingVersion;
    return PageResult(page.items, nextCursor: page.nextCursor);
  }

  /// Reports which posts were shown, feeding the repetition penalty.
  ///
  /// Debounced and batched: a scroll produces dozens of these and one request per post would be a burst
  /// of traffic for telemetry. Fire-and-forget inside the service, so a failure is invisible.
  void _scheduleImpressions(List<Post> posts) {
    final fresh = posts.map((post) => post.id).where(_reported.add).toList(growable: false);
    if (fresh.isEmpty) return;
    _impressionTimer?.cancel();
    _impressionTimer = Timer(const Duration(seconds: 2), () {
      if (!mounted) return;
      NexoraScope.of(context).feed.recordImpressions(fresh);
    });
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final l10n = L10n.of(context);
    return PagedListView<Post>(
      key: _listKey,
      loader: _load,
      header: widget.showTray ? const StoryTray() : null,
      emptyTitle: l10n.emptyFeedTitle,
      emptyMessage: switch (widget.kind) {
        _FeedKind.home => l10n.emptyFeedBody,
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
      endLabel: l10n.feedCaughtUp,
      itemBuilder: (context, post, index) => ViewportImpression(
        batcher: _impressions,
        postId: post.id,
        position: index,
        mediaVisible: post.media.isNotEmpty,
        child: PostCard(
          post: post,
          onChanged: () {},
          onRemoved: () => _listKey.currentState?.removeWhere((item) => item.id == post.id),
          onEdited: (updated) =>
              _listKey.currentState?.replaceWhere((item) => item.id == updated.id, updated),
        ),
      ),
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
      padding: const EdgeInsets.symmetric(horizontal: Space.x12, vertical: Space.x8),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: [
            _Shortcut(icon: Icons.play_circle_outline, label: l10n.reelsTitle, route: '/reels'),
            _Shortcut(icon: Icons.groups_outlined, label: l10n.communitiesTitle, route: '/communities'),
            _Shortcut(icon: Icons.event_outlined, label: l10n.eventsTitle, route: '/events'),
            _Shortcut(icon: Icons.flag_outlined, label: l10n.pagesTitle, route: '/pages'),
          ],
        ),
      ),
    );
  }
}

class _Shortcut extends StatelessWidget {
  const _Shortcut({required this.icon, required this.label, required this.route});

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
