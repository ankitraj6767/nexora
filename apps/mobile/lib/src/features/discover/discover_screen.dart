import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/community.dart';
import '../../models/post.dart';
import '../../models/search.dart';
import '../../models/user_summary.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/paged_list.dart';
import '../../widgets/states.dart';
import '../home/post_card.dart';
import '../home/post_extras.dart';
import '../../theme/brand.dart';

/// Discover: trending topics, people worth following, communities, and recommended posts.
///
/// The list underneath is `GET /feed/discover`: the recommendations module's POSTS pipeline — public posts from
/// people the viewer does not follow, drawn from who their follows follow, hashtags they follow or engage with,
/// their communities, and globally engaging posts as the fallback — ranked by a heuristic formula (not a model,
/// and not chronological), hydrated through the privacy gate. With personalised recommendations off it is the
/// global candidates only; the note under the heading says so in plain words. "Not interested" is the post
/// card's own menu action (`POST /feed/signals/NOT_INTERESTED`), which removes the card here and keeps that
/// author out of recommended posts.
class DiscoverScreen extends StatefulWidget {
  const DiscoverScreen({super.key});

  @override
  State<DiscoverScreen> createState() => _DiscoverScreenState();
}

class _DiscoverScreenState extends State<DiscoverScreen> {
  var _listKey = GlobalKey<PagedListViewState<Post>>();
  var _headerKey = GlobalKey();
  late final Services _services;
  String? _owner;
  late int _epoch, _session;
  int _generation = 0;
  ValueNotifier<bool> _retired = ValueNotifier(false);
  final List<ValueNotifier<bool>> _oldSignals = [];
  StreamSubscription<void>? _credentials;

  String? get _actor =>
      _services.api.hasSession &&
          _services.session.isValidated &&
          _services.session.status == AuthStatus.signedIn
      ? _services.session.profileCacheOwner
      : null;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _actor;
    _epoch = _services.api.credentialEpoch;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_sync);
    _credentials = _services.api.credentialEpochChanges.listen((_) => _sync());
  }

  void _sync() {
    if (!mounted) return;
    final owner = _actor,
        epoch = _services.api.credentialEpoch,
        session = _services.api.sessionGeneration;
    if (owner == _owner && epoch == _epoch && session == _session) return;
    _retired.value = true;
    setState(() {
      _oldSignals.add(_retired);
      _retired = ValueNotifier(false);
      _owner = owner;
      _epoch = epoch;
      _session = session;
      _generation++;
      _listKey = GlobalKey<PagedListViewState<Post>>();
      _headerKey = GlobalKey();
    });
  }

  @override
  void dispose() {
    _services.session.removeListener(_sync);
    _credentials?.cancel();
    _retired.value = true;
    _retired.dispose();
    for (final signal in _oldSignals) {
      signal.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final owner = _owner,
        epoch = _epoch,
        session = _session,
        generation = _generation,
        signal = _retired,
        key = _listKey;
    bool current() =>
        mounted &&
        owner != null &&
        owner == _actor &&
        owner == _owner &&
        epoch == _services.api.credentialEpoch &&
        session == _services.api.sessionGeneration &&
        generation == _generation;

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.navDiscover),
        actions: [
          IconButton(
            onPressed: () => context.push('/search'),
            icon: const Icon(Icons.search),
            tooltip: l10n.emptySearchTitle(Brand.name),
          ),
        ],
      ),
      body: !current()
          ? const SizedBox.shrink()
          : PagedListView<Post>(
              key: key,
              scrollHeader: true,
              header: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  _DiscoverHeader(key: _headerKey),
                  const _RecommendedPostsHeading(),
                ],
              ),
              loader: (cursor) async {
                if (!current()) throw StateError('Discover scope retired');
                final before = cursor is DateTime ? cursor : null;
                final page = await _services.feed.discover(
                  before: before,
                  limit: 20,
                );
                if (!current()) throw StateError('Discover scope retired');
                return PageResult(page.items, nextCursor: page.nextCursor);
              },
              emptyContinuationLabel: l10n.ownListLoadMore,
              emptyTitle: l10n.discoverRecommendedEmptyTitle,
              emptyMessage: l10n.discoverRecommendedEmptyBody,
              emptyIcon: Icons.explore_outlined,
              itemBuilder: (context, post, index) => !current()
                  ? const SizedBox.shrink()
                  : PostCard(
                      key: ValueKey(post.id),
                      post: post,
                      privateScopeCurrent: current,
                      privateScopeRetired: signal,
                      onChanged: () {},
                      onRemoved: () {
                        if (current()) {
                          key.currentState?.removeWhere(
                            (item) => item.id == post.id,
                          );
                        }
                      },
                      onEdited: (post) {
                        if (current()) {
                          key.currentState?.replaceWhere(
                            (item) => item.id == post.id,
                            post,
                          );
                        }
                      },
                    ),
            ),
    );
  }
}

class _DiscoverHeader extends StatefulWidget {
  const _DiscoverHeader({super.key});

  @override
  State<_DiscoverHeader> createState() => _DiscoverHeaderState();
}

class _DiscoverHeaderState extends State<_DiscoverHeader> {
  TrendingSnapshot? _trending;
  bool _trendingRefreshing = false;
  List<Recommendation> _people = const [];
  Map<String, UserSummary> _profiles = const {};
  List<Community> _communities = const [];
  bool _loaded = false;
  final _followBusy = <String>{};
  final _dismissBusy = <String>{}, _dismissReview = <String>{};
  bool _dismissRefreshing = false;
  late final Services _services;
  late int _scopeSession, _scopeEpoch;
  String? _scopeOwner;
  int _loadSequence = 0;
  StreamSubscription<void>? _credentials;

  bool get _ownsScope =>
      _scopeOwner != null &&
      _scopeOwner == _services.session.profileCacheOwner &&
      _scopeSession == _services.api.sessionGeneration &&
      _scopeEpoch == _services.api.credentialEpoch &&
      _services.session.isValidated &&
      _services.api.hasSession;

  void _syncScope() {
    final owner = _services.session.profileCacheOwner;
    final session = _services.api.sessionGeneration,
        epoch = _services.api.credentialEpoch;
    if (!mounted ||
        (owner == _scopeOwner &&
            session == _scopeSession &&
            epoch == _scopeEpoch)) {
      return;
    }
    _scopeOwner = owner;
    _scopeSession = session;
    _scopeEpoch = epoch;
    _loadSequence++;
    setState(() {
      _trending = null;
      _trendingRefreshing = false;
      _people = const [];
      _profiles = const {};
      _communities = const [];
      _followBusy.clear();
      _dismissBusy.clear();
      _dismissReview.clear();
      _dismissRefreshing = false;
      _loaded = false;
    });
    if (owner != null) _load();
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scopeOwner = _services.session.profileCacheOwner;
    _scopeSession = _services.api.sessionGeneration;
    _scopeEpoch = _services.api.credentialEpoch;
    _services.session.addListener(_syncScope);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _syncScope(),
    );
    _load();
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncScope);
    _credentials?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    if (!_ownsScope) return;
    final sequence = ++_loadSequence;
    bool current() => mounted && _ownsScope && sequence == _loadSequence;
    final services = _services;
    // Both fail soft: this is a header above a working list, so an error here hides the section rather
    // than replacing content the user can already use.
    final trending = await _readTrending();
    if (!current()) return;
    final people = await services.discovery
        .currentPeople(limit: 10)
        .catchError((_) => <Recommendation>[]);
    if (!current()) return;
    final profiles = people.isEmpty
        ? <String, UserSummary>{}
        : await services.profiles.summaries(people.map((r) => r.candidateId));
    if (!current()) return;
    final communities = await _suggestedCommunities(services, current);

    if (!current()) return;
    setState(() {
      _trending = trending;
      _people = people;
      _profiles = profiles;
      _communities = communities;
      _loaded = true;
    });
  }

  Future<TrendingSnapshot?> _readTrending() async {
    try {
      return await _services.discovery.trendingSnapshot();
    } catch (_) {
      return null;
    }
  }

  Future<void> _retryTrending() async {
    if (!_ownsScope || _trendingRefreshing) return;
    final sequence = _loadSequence;
    setState(() => _trendingRefreshing = true);
    final snapshot = await _readTrending();
    if (!mounted || !_ownsScope || sequence != _loadSequence) return;
    setState(() {
      _trending = snapshot;
      _trendingRefreshing = false;
    });
  }

  /// Communities recommended for the viewer, falling back to the public directory when the recommender has none
  /// yet (a new account). Each candidate is re-read through `GET /communities/{id}`, which applies the viewer's
  /// visibility; one that is refused is dropped rather than shown by id. Communities the viewer already belongs
  /// to are not suggestions.
  Future<List<Community>> _suggestedCommunities(
    Services services,
    bool Function() current,
  ) async {
    const shown = 4;
    final recommended = await services.discovery
        .communities(limit: shown)
        .catchError((_) => <Recommendation>[]);
    if (!current()) return const [];
    List<Community> found;
    if (recommended.isNotEmpty) {
      final loaded = await Future.wait(
        recommended.map(
          (r) => services.communities
              .byId(r.candidateId)
              .then<Community?>((community) => community)
              .catchError((_) => null),
        ),
      );
      found = loaded.whereType<Community>().toList();
    } else {
      found = await services.communities
          .discover(limit: shown * 2)
          .then((page) => page.items)
          .catchError((_) => <Community>[]);
    }
    return found
        .where((community) => community.viewerRole == null)
        .take(shown)
        .toList();
  }

  Future<void> _follow(Recommendation recommendation) async {
    if (!_ownsScope ||
        _followBusy.contains(recommendation.candidateId) ||
        _dismissBusy.contains(recommendation.candidateId) ||
        _dismissReview.contains(recommendation.candidateId) ||
        _dismissRefreshing ||
        !_people.contains(recommendation)) {
      return;
    }
    final owner = _scopeOwner;
    final session = _scopeSession, epoch = _scopeEpoch;
    bool current() =>
        mounted &&
        _ownsScope &&
        owner == _scopeOwner &&
        session == _scopeSession &&
        epoch == _scopeEpoch;
    final words = L10n.of(context);
    setState(() => _followBusy.add(recommendation.candidateId));
    try {
      final outcome = await _services.social.follow(recommendation.candidateId);
      if (!mounted || !current()) return;
      if (outcome == FollowOutcome.following) {
        _services.analytics.record(
          'follow_created',
          properties: {
            'targetUserId': recommendation.candidateId,
            'source': 'suggestion',
          },
        );
      }
      setState(
        () => _people = _people
            .where((r) => r.candidateId != recommendation.candidateId)
            .toList(),
      );
      showMessage(
        context,
        outcome == FollowOutcome.following
            ? words.actionFollowing
            : words.profileRequestSent,
      );
      // Ranking feedback is independent of the confirmed follow receipt.
      if (!current()) return;
      await _services.discovery
          .acceptRecommendation(
            domain: recommendation.domain,
            candidateId: recommendation.candidateId,
          )
          .catchError((_) {});
    } catch (error) {
      if (mounted && current()) {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (current()) {
        setState(() => _followBusy.remove(recommendation.candidateId));
      }
    }
  }

  Future<void> _dismiss(Recommendation recommendation) async {
    final id = recommendation.candidateId;
    if (!_ownsScope ||
        recommendation.domain != 'PEOPLE' ||
        !_people.contains(recommendation) ||
        _followBusy.contains(id) ||
        _dismissBusy.contains(id) ||
        _dismissReview.contains(id) ||
        _dismissRefreshing) {
      return;
    }
    final owner = _scopeOwner, session = _scopeSession, epoch = _scopeEpoch;
    bool current() =>
        mounted &&
        _ownsScope &&
        owner == _scopeOwner &&
        session == _scopeSession &&
        epoch == _scopeEpoch &&
        _people.contains(recommendation);
    setState(() => _dismissBusy.add(id));
    try {
      await _services.discovery.dismissRecommendation(
        domain: recommendation.domain,
        candidateId: id,
      );
      if (!current()) return;
      setState(() {
        _people = _people.where((r) => !identical(r, recommendation)).toList();
        _dismissBusy.remove(id);
      });
    } catch (_) {
      if (current()) {
        setState(() {
          _dismissBusy.remove(id);
          _dismissReview.add(id);
        });
      }
    }
  }

  /// This deliberately fetches current suggestions (not a dismissal status).
  /// Absence from the new set is never presented as confirmation of the old action.
  Future<void> _refreshSuggestions() async {
    if (!_ownsScope ||
        _dismissRefreshing ||
        _dismissBusy.isNotEmpty ||
        _followBusy.isNotEmpty) {
      return;
    }
    final owner = _scopeOwner, session = _scopeSession, epoch = _scopeEpoch;
    bool current() =>
        mounted &&
        _ownsScope &&
        owner == _scopeOwner &&
        session == _scopeSession &&
        epoch == _scopeEpoch;
    setState(() => _dismissRefreshing = true);
    try {
      final people = await _services.discovery.currentPeople(limit: 10);
      if (!current()) return;
      final profiles = people.isEmpty
          ? <String, UserSummary>{}
          : await _services.profiles.summaries(
              people.map((r) => r.candidateId),
            );
      if (!current()) return;
      setState(() {
        _people = people;
        _profiles = profiles;
        _dismissReview.clear();
      });
    } catch (_) {
      if (mounted && current()) {
        showMessage(
          context,
          L10n.of(context).discoverRefreshSuggestionsFailed,
          isError: true,
        );
      }
    } finally {
      if (current()) setState(() => _dismissRefreshing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    if (!_ownsScope || !_loaded) return const SizedBox.shrink();
    final trending = _trending;

    return Container(
      decoration: BoxDecoration(
        color: colors.surface,
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      padding: const EdgeInsets.only(bottom: Space.x8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _SectionLabel(l10n.discoverTrending),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: Space.x12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(l10n.discoverTrendingTransparency),
                if (_trendingRefreshing)
                  const LinearProgressIndicator()
                else if (trending == null) ...[
                  Text(l10n.discoverTrendingUnavailable),
                  TextButton(
                    onPressed: _retryTrending,
                    child: Text(l10n.actionRetry),
                  ),
                ] else if (trending.computedAt == null)
                  Text(l10n.discoverTrendingNotReady)
                else ...[
                  Text(
                    l10n.discoverTrendingComputedAt(
                      MaterialLocalizations.of(
                        context,
                      ).formatShortDate(trending.computedAt!.toLocal()),
                      MaterialLocalizations.of(context).formatTimeOfDay(
                        TimeOfDay.fromDateTime(trending.computedAt!.toLocal()),
                      ),
                    ),
                  ),
                  if (trending.terms.isEmpty)
                    Text(l10n.discoverTrendingEmpty)
                  else
                    Wrap(
                      spacing: Space.x6,
                      runSpacing: Space.x6,
                      children: [
                        for (final term in trending.terms)
                          ActionChip(
                            label: Text(
                              '#${term.term} · ${l10n.discoverTrendingAuthors(term.volume)}',
                              style: const TextStyle(fontSize: 12),
                            ),
                            onPressed: () =>
                                context.push(hashtagRoute(term.term)),
                            side: BorderSide(color: colors.border),
                            backgroundColor: colors.surface,
                            visualDensity: VisualDensity.compact,
                          ),
                      ],
                    ),
                ],
              ],
            ),
          ),
          const SizedBox(height: Space.x8),
          if (_dismissReview.isNotEmpty)
            NoticeBanner(
              message: l10n.discoverDismissUnconfirmed,
              icon: Icons.info_outline,
              tone: NoticeTone.warning,
              actionLabel:
                  _dismissRefreshing ||
                      _dismissBusy.isNotEmpty ||
                      _followBusy.isNotEmpty
                  ? null
                  : l10n.discoverRefreshSuggestions,
              onAction: _refreshSuggestions,
            ),
          if (_people.isNotEmpty) ...[
            _SectionLabel(l10n.discoverPeople),
            SizedBox(
              // Allow the actual card's name, two-line explanation and
              // accessible button to fit, including enlarged text.
              height:
                  192 +
                  (MediaQuery.textScalerOf(context).scale(13) +
                              2 * MediaQuery.textScalerOf(context).scale(11) +
                              MediaQuery.textScalerOf(context).scale(12) -
                              47)
                          .clamp(0.0, 160.0) *
                      1.5,
              child: ListView.builder(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                itemCount: _people.length,
                itemBuilder: (context, index) {
                  final recommendation = _people[index];
                  final profile = _profiles[recommendation.candidateId];
                  // An id the viewer may not see is absent from the summaries answer. Skipping it is
                  // correct: rendering a card labelled with a raw UUID would be worse than one fewer
                  // suggestion.
                  if (profile == null) return const SizedBox.shrink();
                  final unavailable =
                      _dismissBusy.contains(recommendation.candidateId) ||
                      _dismissReview.contains(recommendation.candidateId) ||
                      _followBusy.contains(recommendation.candidateId) ||
                      _dismissRefreshing;
                  return _PersonCard(
                    key: ValueKey(recommendation.candidateId),
                    profile: profile,
                    reason: recommendation.reason,
                    onFollow: unavailable
                        ? null
                        : () => _follow(recommendation),
                    onDismiss: unavailable
                        ? null
                        : () => _dismiss(recommendation),
                  );
                },
              ),
            ),
          ],
          if (_communities.isNotEmpty) ...[
            _SectionLabel(l10n.discoverCommunities),
            for (final community in _communities)
              ListTile(
                key: ValueKey('discover-community-${community.id}'),
                onTap: () => context.push('/c/${community.id}'),
                leading: Container(
                  width: 40,
                  height: 40,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    color: colors.surfaceSunken,
                    shape: BoxShape.circle,
                  ),
                  child: Icon(
                    Icons.groups_outlined,
                    size: 19,
                    color: colors.textMuted,
                  ),
                ),
                title: Text(
                  community.name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    fontSize: 14,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                subtitle: Text(
                  l10n.discoverCommunityMembers(community.memberCount),
                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                ),
                trailing: const Icon(Icons.chevron_right),
              ),
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: TextButton(
                onPressed: () => context.push('/communities'),
                child: Text(l10n.discoverCommunitiesBrowse),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _SectionLabel extends StatelessWidget {
  const _SectionLabel(this.label);

  final String label;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsetsDirectional.fromSTEB(
        Space.x16,
        Space.x16,
        Space.x16,
        Space.x8,
      ),
      child: Text(
        label,
        style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
      ),
    );
  }
}

/// "Recommended posts" and one line saying how they are chosen — honestly: a simple formula, personal signals
/// only when personalised recommendations are on. Part of the list header, so it frames the loading, empty and
/// error states too.
class _RecommendedPostsHeading extends StatelessWidget {
  const _RecommendedPostsHeading();

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Semantics(
      container: true,
      child: Padding(
        padding: const EdgeInsetsDirectional.fromSTEB(
          Space.x16,
          Space.x16,
          Space.x16,
          Space.x8,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Semantics(
              header: true,
              child: Text(
                l10n.discoverRecommendedPosts,
                style: const TextStyle(
                  fontWeight: FontWeight.w600,
                  fontSize: 14,
                ),
              ),
            ),
            const SizedBox(height: Space.x4),
            Text(
              l10n.discoverRecommendedPostsNote,
              style: TextStyle(fontSize: 12, color: colors.textMuted),
            ),
          ],
        ),
      ),
    );
  }
}

class _PersonCard extends StatelessWidget {
  const _PersonCard({
    super.key,
    required this.profile,
    required this.reason,
    required this.onFollow,
    required this.onDismiss,
  });

  final UserSummary profile;
  final String? reason;
  final VoidCallback? onFollow;
  final VoidCallback? onDismiss;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Container(
      width:
          156 +
          (MediaQuery.textScalerOf(context).scale(13) - 13).clamp(0.0, 32.0) *
              2,
      margin: const EdgeInsetsDirectional.only(end: Space.x8),
      padding: const EdgeInsets.all(Space.x12),
      decoration: BoxDecoration(
        border: Border.all(color: colors.border),
        borderRadius: BorderRadius.circular(Radii.lg),
      ),
      child: Column(
        children: [
          SizedBox(
            width: double.infinity,
            height: 48,
            child: Stack(
              alignment: Alignment.center,
              children: [
                GestureDetector(
                  onTap: () =>
                      context.push('/u/${profile.handle ?? profile.userId}'),
                  child: Avatar(
                    label: profile.title,
                    seed: profile.userId,
                    size: 44,
                  ),
                ),
                PositionedDirectional(
                  end: 0,
                  top: 0,
                  child: IconButton(
                    onPressed: onDismiss,
                    icon: const Icon(Icons.close),
                    iconSize: 14,
                    visualDensity: VisualDensity.compact,
                    constraints: const BoxConstraints(
                      minWidth: 48,
                      minHeight: 48,
                    ),
                    tooltip: l10n.discoverNotInterested,
                    color: colors.textSubtle,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: Space.x8),
          Text(
            profile.title,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
          ),
          Text(
            // The reason is shown only when the server marked it explainable. A suggestion derived from
            // something the viewer should not learn about is unlabelled rather than paraphrased.
            reason ?? l10n.discoverSuggested,
            maxLines: 2,
            textAlign: TextAlign.center,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(fontSize: 11, color: colors.textSubtle),
          ),
          const Spacer(),
          SizedBox(
            width: double.infinity,
            child: FilledButton(
              onPressed: onFollow,
              style: FilledButton.styleFrom(
                minimumSize: const Size(0, 32),
                textStyle: const TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                ),
              ),
              child: Text(l10n.actionFollow),
            ),
          ),
        ],
      ),
    );
  }
}
