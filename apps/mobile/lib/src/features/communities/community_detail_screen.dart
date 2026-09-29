import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/community.dart';
import '../../models/post.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/states.dart';
import '../home/post_card.dart';
import 'community_events_section.dart';
import 'community_removal.dart';

/// A community: its posts, its rules, and the controls for whoever is looking.
///
/// The three visibilities behave differently and this screen honours that rather than flattening it:
///
///  - `PUBLIC` — everything readable.
///  - `RESTRICTED` — name, description and rules are published so the join button is *findable*, while the
///    roster and posts answer `403`. So the page renders with a join prompt instead of an error.
///  - `PRIVATE` — a `404` to a non-member, identical to a community that does not exist. Nothing here can
///    distinguish the two, and it must not try.
///
/// The client renders from [Community.canRead] rather than inferring readability from the visibility value.
class CommunityDetailScreen extends StatefulWidget {
  const CommunityDetailScreen({super.key, required this.communityId});

  final String communityId;

  @override
  State<CommunityDetailScreen> createState() => _CommunityDetailScreenState();
}

class _CommunityDetailScreenState extends State<CommunityDetailScreen> {
  Community? _community;
  List<Post> _posts = const [];

  /// Pinned posts, most recently pinned first (`GET /communities/{id}/pins`). Rendered above the timeline and
  /// removed from it, so a pinned post appears once.
  List<Post> _pins = const [];

  /// Posts with a pin or unpin in flight, so the control cannot be tapped twice.
  final Set<String> _pinBusy = {};

  /// Posts with a moderator removal in flight.
  final Set<String> _removeBusy = {};
  List<CommunityRule> _rules = const [];
  List<CommunityAnnouncement> _announcements = const [];
  Object? _error;
  bool _loading = true;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    final services = NexoraScope.of(context);
    try {
      final community = await services.communities.byId(widget.communityId);

      // Rules are readable for RESTRICTED too, which is the whole point of that visibility. Posts and
      // announcements are gated, so they are fetched only when the server says the viewer may read.
      final rules = await services.communities
          .rules(widget.communityId)
          .catchError((_) => <CommunityRule>[]);

      var posts = <Post>[];
      var pins = <Post>[];
      var announcements = <CommunityAnnouncement>[];
      if (community.canRead) {
        posts = await services.posts
            .inCommunity(widget.communityId)
            .then((page) => page.items)
            .catchError((_) => <Post>[]);
        pins = await services.posts
            .communityPins(widget.communityId)
            .catchError((_) => <Post>[]);
        announcements = await services.communities
            .announcements(widget.communityId)
            .catchError((_) => <CommunityAnnouncement>[]);
      }

      if (!mounted) return;
      setState(() {
        _community = community;
        _rules = rules;
        _posts = posts;
        _pins = pins;
        _announcements = announcements;
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _join() async {
    final l10n = L10n.of(context);
    setState(() => _busy = true);
    try {
      await NexoraScope.of(context).communities.join(widget.communityId);
      await _load();
      if (mounted) {
        final community = _community;
        showMessage(
          context,
          community?.viewerRequestPending == true
              ? l10n.communityDetailRequestSent
              : l10n.communityInvitesJoined,
        );
      }
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// Pins or unpins [post]. Moderator or owner only — the control is only drawn for them, and the server
  /// enforces it. Not optimistic: the pinned list is re-read after the server agreed, so the page shows what
  /// every visitor now sees.
  Future<void> _setPinned(Post post, {required bool pin}) async {
    final l10n = L10n.of(context);
    final messenger = ScaffoldMessenger.of(context);
    final services = NexoraScope.of(context);
    setState(() => _pinBusy.add(post.id));
    showMessage(context, pin ? l10n.communityPinPinning : l10n.communityPinUnpinning);
    try {
      if (pin) {
        await services.posts.pinInCommunity(widget.communityId, post.id);
      } else {
        await services.posts.unpinInCommunity(widget.communityId, post.id);
      }
      final pins = await services.posts.communityPins(widget.communityId);
      final posts = await services.posts
          .inCommunity(widget.communityId)
          .then((page) => page.items)
          .catchError((_) => _posts);
      if (!mounted) return;
      setState(() {
        _pins = pins;
        _posts = posts;
      });
      messenger.hideCurrentSnackBar();
      showMessage(context, pin ? l10n.communityPinPinned : l10n.communityPinUnpinned);
    } catch (error) {
      if (!mounted) return;
      messenger.hideCurrentSnackBar();
      final atCap = error is ApiException && error.fieldCode('postId') == 'TOO_MANY_PINS';
      showMessage(context, atCap ? l10n.communityPinLimit : describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _pinBusy.remove(post.id));
    }
  }

  /// Removes [post] from the community on a moderator's decision (V1078), after the reason sheet.
  ///
  /// Not optimistic: the post leaves the lists once the server agreed. A refusal keeps it with the server's
  /// reason — 403 when the moderator does not outrank the author, 404 when it is gone or, indistinguishably,
  /// when a block stands between the two.
  Future<void> _remove(Post post) async {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    final choice = await showModalBottomSheet<CommunityRemovalChoice>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (context) => const CommunityRemovalSheet(),
    );
    if (choice == null || !mounted) return;
    setState(() => _removeBusy.add(post.id));
    try {
      await services.posts.removeFromCommunity(widget.communityId, post.id,
          reason: choice.reason, note: choice.note);
      if (!mounted) return;
      setState(() {
        _posts = _posts.where((p) => p.id != post.id).toList(growable: false);
        _pins = _pins.where((p) => p.id != post.id).toList(growable: false);
      });
      showMessage(context, l10n.communityRemoved);
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _removeBusy.remove(post.id));
    }
  }

  Future<void> _leave() async {
    final l10n = L10n.of(context);
    final ok = await confirmDestructive(
      context,
      title: l10n.communityDetailLeaveTitle,
      message: l10n.communityDetailLeaveBody,
      confirmLabel: l10n.actionLeave,
      cancelLabel: l10n.actionCancel,
    );
    if (!ok || !mounted) return;
    setState(() => _busy = true);
    try {
      await NexoraScope.of(context).communities.leave(widget.communityId);
      await _load();
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final community = _community;

    return Scaffold(
      appBar: AppBar(
        title: Text(community?.name ?? l10n.communitiesTitle),
        actions: [
          if (community != null && community.canModerate)
            IconButton(
              onPressed: () => context.push('/c/${widget.communityId}/moderation'),
              icon: const Icon(Icons.shield_outlined),
              tooltip: l10n.communitiesModeration,
            ),
          if (community != null && community.canAdminister)
            IconButton(
              onPressed: () => context.push('/c/${widget.communityId}/settings'),
              icon: const Icon(Icons.settings_outlined),
              tooltip: l10n.settingsTitle,
            ),
        ],
      ),
      floatingActionButton: community != null && community.isMember && community.canRead
          ? FloatingActionButton(
              onPressed: () => context.push('/compose', extra: {
                'communityId': community.id,
                'communityName': community.name,
              }),
              tooltip: l10n.navCreate,
              child: const Icon(Icons.add),
            )
          : null,
      body: _loading
          ? const SkeletonFeed(rows: 3)
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : community == null
                  ? EmptyStateView(
                      title: l10n.communityDetailUnavailableTitle,
                      message: l10n.communityDetailUnavailableBody,
                      icon: Icons.lock_outline,
                    )
                  : RefreshIndicator(
                      onRefresh: _load,
                      child: ListView(
                        children: [
                          _header(context, community),
                          if (!community.canRead)
                            Padding(
                              padding: const EdgeInsets.symmetric(vertical: Space.x32),
                              child: EmptyStateView(
                                title: l10n.communityDetailMembersOnly,
                                message: l10n.communitiesRestrictedNotice,
                                icon: Icons.lock_outline,
                              ),
                            )
                          else ...[
                            if (_announcements.isNotEmpty) _announcementsBlock(context),
                            CommunityEventsSection(community: community),
                            for (final post in _pins) _postEntry(context, community, post, pinned: true),
                            if (_timeline.isEmpty && _pins.isEmpty)
                              Padding(
                                padding: const EdgeInsets.symmetric(vertical: Space.x40),
                                child: EmptyStateView(
                                  title: l10n.communityDetailNoPostsTitle,
                                  message: community.isMember
                                      ? l10n.communityDetailNoPostsMember
                                      : l10n.communityDetailNoPostsVisitor,
                                  icon: Icons.article_outlined,
                                ),
                              )
                            else
                              for (final post in _timeline)
                                _postEntry(context, community, post, pinned: false),
                          ],
                          const SizedBox(height: Space.x40),
                        ],
                      ),
                    ),
    );
  }

  /// The timeline without the pinned posts, which are already shown above it.
  List<Post> get _timeline {
    final pinned = _pins.map((post) => post.id).toSet();
    return _posts.where((post) => !pinned.contains(post.id)).toList(growable: false);
  }

  /// One post: a "Pinned" label above a pinned one, and for moderators Pin / Unpin in the post's overflow menu.
  Widget _postEntry(BuildContext context, Community community, Post post, {required bool pinned}) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final busy = _pinBusy.contains(post.id);
    return Column(
      key: ValueKey('community-post-${pinned ? 'pinned-' : ''}${post.id}'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (pinned)
          Semantics(
            label: l10n.communityPinnedSemantics,
            excludeSemantics: true,
            child: Padding(
              padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x12, Space.x16, 0),
              child: Row(
                children: [
                  Icon(Icons.push_pin, size: 14, color: colors.accent),
                  const SizedBox(width: Space.x6),
                  Text(
                    l10n.communityPinnedLabel,
                    style: TextStyle(
                      color: colors.accentText,
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ],
              ),
            ),
          ),
        PostCard(
          post: post,
          onChanged: () => setState(() {}),
          onRemoved: () => setState(() {
            _posts = _posts.where((p) => p.id != post.id).toList();
            _pins = _pins.where((p) => p.id != post.id).toList();
          }),
          // Moderator tools live in the post's own overflow menu rather than under every post, and only for
          // moderators — the server enforces the role either way.
          extraActions: community.canModerate
              ? [
                  PostCardAction(
                    key: ValueKey('community-${pinned ? 'unpin' : 'pin'}-${post.id}'),
                    icon: pinned ? Icons.push_pin_outlined : Icons.push_pin,
                    label: pinned ? l10n.communityUnpin : l10n.communityPin,
                    semanticsLabel: pinned
                        ? l10n.communityUnpinLabel(post.bylineTitle)
                        : l10n.communityPinLabel(post.bylineTitle),
                    enabled: !busy,
                    onSelected: () => _setPinned(post, pin: !pinned),
                  ),
                  // Remove (V1078): published posts by somebody else only. A moderator's own post is deleted,
                  // not removed, and a held one is decided in the moderation queue — the server refuses both.
                  if (!post.isOwn && !post.pendingApproval && post.state == 'PUBLISHED')
                    PostCardAction(
                      key: ValueKey('community-remove-${post.id}'),
                      icon: Icons.remove_circle_outline,
                      label: l10n.communityRemovePost,
                      semanticsLabel: l10n.communityRemovePostLabel(post.bylineTitle),
                      enabled: !busy && !_removeBusy.contains(post.id),
                      onSelected: () => _remove(post),
                    ),
                ]
              : const [],
        ),
      ],
    );
  }

  Widget _header(BuildContext context, Community community) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    return Container(
      padding: const EdgeInsets.all(Space.x16),
      decoration: BoxDecoration(
        color: colors.surface,
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 52,
                height: 52,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: colors.surfaceSunken,
                  borderRadius: BorderRadius.circular(Radii.md),
                ),
                child: Icon(Icons.groups_outlined, size: 24, color: colors.textMuted),
              ),
              const SizedBox(width: Space.x12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      community.name,
                      style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
                    ),
                    Text(
                      [
                        l10n.communityListMemberCount(
                            community.memberCount, compactCount(community.memberCount)),
                        l10n.communityDetailPostCount(
                            community.postCount, compactCount(community.postCount)),
                      ].join(' · '),
                      style: TextStyle(color: colors.textMuted, fontSize: 12),
                    ),
                  ],
                ),
              ),
            ],
          ),
          if (community.description != null && community.description!.isNotEmpty) ...[
            const SizedBox(height: Space.x12),
            Text(community.description!, style: const TextStyle(fontSize: 14, height: 1.45)),
          ],
          const SizedBox(height: Space.x12),
          Wrap(
            spacing: Space.x6,
            runSpacing: Space.x6,
            children: [
              Pill(
                label: switch (community.visibility) {
                  'PUBLIC' => l10n.communitySettingsVisibilityPublic,
                  'RESTRICTED' => l10n.communitySettingsVisibilityRestricted,
                  'PRIVATE' => l10n.communitySettingsVisibilityPrivate,
                  _ => community.visibility,
                },
                icon: community.visibility == 'PUBLIC' ? Icons.public : Icons.lock_outline,
              ),
              if (community.category != null) Pill(label: community.category!),
              if (community.postApprovalRequired)
                Pill(label: l10n.communityDetailPostsReviewed, icon: Icons.fact_check_outlined),
              if (community.quarantined)
                Pill(
                  label: l10n.communityDetailQuarantined,
                  color: colors.warning,
                  background: colors.warningSubtle,
                  icon: Icons.warning_amber_outlined,
                ),
            ],
          ),
          const SizedBox(height: Space.x16),
          if (community.viewerBanned)
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(Space.x12),
              decoration: BoxDecoration(
                color: colors.dangerSubtle,
                borderRadius: BorderRadius.circular(Radii.md),
              ),
              child: Text(
                l10n.communityDetailBanned,
                style: TextStyle(color: colors.danger, fontSize: 13),
              ),
            )
          else
            Row(
              children: [
                Expanded(
                  child: community.isMember
                      ? OutlinedButton(
                          // The owner cannot leave — ownership has to be transferred first, which the
                          // server enforces. Disabling the control is clearer than letting it fail.
                          onPressed: _busy || community.isOwner ? null : _leave,
                          child: Text(community.isOwner ? l10n.communityDetailYouOwn : l10n.actionLeave),
                        )
                      : community.viewerRequestPending
                          ? OutlinedButton(
                              onPressed: null,
                              child: Text(l10n.communitiesRequestPending),
                            )
                          : FilledButton(
                              onPressed: _busy ? null : _join,
                              child: Text(community.joinNeedsApproval
                                  ? l10n.communityDetailAskToJoin
                                  : l10n.actionJoin),
                            ),
                ),
                const SizedBox(width: Space.x8),
                OutlinedButton(
                  onPressed: () => context.push('/c/${community.id}/members'),
                  style: OutlinedButton.styleFrom(minimumSize: const Size(kTapTarget, kTapTarget)),
                  child: const Icon(Icons.people_outline, size: 18),
                ),
              ],
            ),
          if (_rules.isNotEmpty) ...[
            const SizedBox(height: Space.x16),
            ExpansionTile(
              tilePadding: EdgeInsets.zero,
              childrenPadding: const EdgeInsets.only(bottom: Space.x8),
              title: Text(
                l10n.communityModerationTabWithCount(l10n.communitiesRules, _rules.length),
                style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
              ),
              children: [
                for (final rule in _rules)
                  Padding(
                    padding: const EdgeInsets.only(bottom: Space.x8),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        // Numbered by the server's own `position`, which past moderation decisions cite —
                        // so this is not a list index.
                        Text(
                          '${rule.position}.',
                          style: TextStyle(color: colors.textSubtle, fontSize: 13),
                        ),
                        const SizedBox(width: Space.x8),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(rule.title, style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w500)),
                              if (rule.detail != null && rule.detail!.isNotEmpty)
                                Text(
                                  rule.detail!,
                                  style: TextStyle(color: colors.textMuted, fontSize: 12, height: 1.35),
                                ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
              ],
            ),
          ],
        ],
      ),
    );
  }

  Widget _announcementsBlock(BuildContext context) {
    final colors = context.colors;
    return Container(
      margin: const EdgeInsets.all(Space.x12),
      padding: const EdgeInsets.all(Space.x12),
      decoration: BoxDecoration(
        color: colors.accentSubtle,
        borderRadius: BorderRadius.circular(Radii.lg),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.campaign_outlined, size: 16, color: colors.accent),
              const SizedBox(width: Space.x6),
              Text(
                L10n.of(context).communitiesAnnouncements,
                style: TextStyle(
                  color: colors.accentText,
                  fontWeight: FontWeight.w600,
                  fontSize: 13,
                ),
              ),
            ],
          ),
          const SizedBox(height: Space.x8),
          for (final announcement in _announcements.take(3))
            Padding(
              padding: const EdgeInsets.only(bottom: Space.x6),
              child: Text(
                announcement.body,
                style: const TextStyle(fontSize: 13, height: 1.4),
              ),
            ),
        ],
      ),
    );
  }
}
