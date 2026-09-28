import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/post.dart';
import '../../models/search.dart';
import '../../models/user_summary.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/paged_list.dart';
import '../../widgets/states.dart';
import '../home/post_card.dart';
import '../home/post_extras.dart';

/// Discover: trending topics, people worth following, and recent public posts.
///
/// The header is where the recommendations live and the list underneath is deliberately **chronological
/// public posts**, not a second ranked feed. Calling it a recommendation surface when it is a reverse-
/// chronological query would misdescribe it; the ranked surface is Home.
class DiscoverScreen extends StatefulWidget {
  const DiscoverScreen({super.key});

  @override
  State<DiscoverScreen> createState() => _DiscoverScreenState();
}

class _DiscoverScreenState extends State<DiscoverScreen> {
  final _listKey = GlobalKey<PagedListViewState<Post>>();

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.navDiscover),
        actions: [
          IconButton(
            onPressed: () => context.push('/search'),
            icon: const Icon(Icons.search),
            tooltip: l10n.emptySearchTitle,
          ),
        ],
      ),
      body: PagedListView<Post>(
        key: _listKey,
        header: const _DiscoverHeader(),
        loader: (cursor) async {
          final before = cursor is DateTime ? cursor : null;
          final posts = await services.posts.publicRecent(before: before, limit: 20);
          // A bare array with no cursor, so the next page is keyed on the oldest row we hold. A short
          // page still may not be the end, so the cursor is null only when the page is truly empty.
          return PageResult(
            posts,
            nextCursor: posts.isEmpty ? null : posts.last.createdAt,
          );
        },
        emptyTitle: l10n.discoverEmptyTitle,
        emptyMessage: l10n.discoverEmptyBody,
        emptyIcon: Icons.explore_outlined,
        itemBuilder: (context, post, index) => PostCard(
          post: post,
          onChanged: () {},
          onRemoved: () => _listKey.currentState?.removeWhere((item) => item.id == post.id),
        ),
      ),
    );
  }
}

class _DiscoverHeader extends StatefulWidget {
  const _DiscoverHeader();

  @override
  State<_DiscoverHeader> createState() => _DiscoverHeaderState();
}

class _DiscoverHeaderState extends State<_DiscoverHeader> {
  List<TrendingTerm> _trending = const [];
  List<Recommendation> _people = const [];
  Map<String, UserSummary> _profiles = const {};
  bool _loaded = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final services = NexoraScope.of(context);
    // Both fail soft: this is a header above a working list, so an error here hides the section rather
    // than replacing content the user can already use.
    final trending = await services.discovery.trending(limit: 8).catchError((_) => <TrendingTerm>[]);
    final people = await services.discovery.people(limit: 10).catchError((_) => <Recommendation>[]);
    final profiles = people.isEmpty
        ? <String, UserSummary>{}
        : await services.profiles.summaries(people.map((r) => r.candidateId));

    if (!mounted) return;
    setState(() {
      _trending = trending;
      _people = people;
      _profiles = profiles;
      _loaded = true;
    });
  }

  Future<void> _follow(Recommendation recommendation) async {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    try {
      await services.social.follow(recommendation.candidateId);
      services.analytics.record('follow_created', properties: {
        'targetUserId': recommendation.candidateId,
        'source': 'suggestion',
      });
      await services.discovery.acceptRecommendation(
        domain: recommendation.domain,
        candidateId: recommendation.candidateId,
      );
      if (!mounted) return;
      setState(() => _people = _people.where((r) => r.candidateId != recommendation.candidateId).toList());
      showMessage(context, l10n.actionFollowing);
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _dismiss(Recommendation recommendation) async {
    final services = NexoraScope.of(context);
    // Removed locally first, then suppressed server-side. "Not interested" that reappears on the next
    // load is an animation rather than a control, so the server call is what matters and its failure is
    // surfaced.
    setState(() => _people = _people.where((r) => r.candidateId != recommendation.candidateId).toList());
    try {
      await services.discovery.dismissRecommendation(
        domain: recommendation.domain,
        candidateId: recommendation.candidateId,
      );
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    if (!_loaded) return const SizedBox.shrink();
    if (_trending.isEmpty && _people.isEmpty) return const SizedBox.shrink();

    return Container(
      decoration: BoxDecoration(
        color: colors.surface,
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      padding: const EdgeInsets.only(bottom: Space.x8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (_trending.isNotEmpty) ...[
            _SectionLabel(l10n.discoverTrending),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: Space.x12),
              child: Wrap(
                spacing: Space.x6,
                runSpacing: Space.x6,
                children: [
                  for (final term in _trending)
                    ActionChip(
                      label: Text('#${term.term}', style: const TextStyle(fontSize: 12)),
                      onPressed: () => context.push(hashtagRoute(term.term)),
                      side: BorderSide(color: colors.border),
                      backgroundColor: colors.surface,
                      visualDensity: VisualDensity.compact,
                    ),
                ],
              ),
            ),
            const SizedBox(height: Space.x8),
          ],
          if (_people.isNotEmpty) ...[
            _SectionLabel(l10n.discoverPeople),
            SizedBox(
              height: 156,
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
                  return _PersonCard(
                    profile: profile,
                    reason: recommendation.reason,
                    onFollow: () => _follow(recommendation),
                    onDismiss: () => _dismiss(recommendation),
                  );
                },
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
      padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x16, Space.x16, Space.x8),
      child: Text(
        label,
        style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
      ),
    );
  }
}

class _PersonCard extends StatelessWidget {
  const _PersonCard({
    required this.profile,
    required this.reason,
    required this.onFollow,
    required this.onDismiss,
  });

  final UserSummary profile;
  final String? reason;
  final VoidCallback onFollow;
  final VoidCallback onDismiss;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Container(
      width: 140,
      margin: const EdgeInsetsDirectional.only(end: Space.x8),
      padding: const EdgeInsets.all(Space.x12),
      decoration: BoxDecoration(
        border: Border.all(color: colors.border),
        borderRadius: BorderRadius.circular(Radii.lg),
      ),
      child: Column(
        children: [
          Stack(
            children: [
              GestureDetector(
                onTap: () => context.push('/u/${profile.handle ?? profile.userId}'),
                child: Avatar(label: profile.title, seed: profile.userId, size: 44),
              ),
              PositionedDirectional(
                end: -14,
                top: -14,
                child: IconButton(
                  onPressed: onDismiss,
                  icon: const Icon(Icons.close),
                  iconSize: 14,
                  visualDensity: VisualDensity.compact,
                  tooltip: l10n.discoverNotInterested,
                  color: colors.textSubtle,
                ),
              ),
            ],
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
                textStyle: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
              ),
              child: Text(l10n.actionFollow),
            ),
          ),
        ],
      ),
    );
  }
}
