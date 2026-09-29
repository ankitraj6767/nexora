import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/post.dart';
import '../../models/profile.dart';
import '../../models/user_summary.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/birthday_format.dart';
import '../../util/external_links.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/external_link_sheet.dart';
import '../../widgets/paged_list.dart';
import '../../widgets/post_media.dart';
import '../media/media_viewer_screen.dart';
import '../../widgets/states.dart';
import '../home/post_card.dart';
import '../moderation/report_sheet.dart';
import '../stories/highlights_row.dart';
import 'profile_communities_tab.dart';
import 'profile_reels_tab.dart';
import '../../theme/brand.dart';

/// A profile — the viewer's own when [handle] is null, somebody else's otherwise.
///
/// One screen for both because they are the same object with a different set of available actions, and
/// two screens would mean two places that render a bio and drift apart. The distinction is carried by
/// `isSelf`, which the **server** decides.
///
/// What the server withholds, this screen shows as withheld rather than as zero. A hidden follower list
/// comes back absent, not empty, and "—" is the honest rendering: `0 followers` is a claim the server
/// never made.
class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key, this.handle});

  /// A handle or a user id. Null means "me".
  final String? handle;

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  Profile? _profile;
  Relationship? _relationship;
  List<Post> _posts = const [];
  Object? _error;
  bool _loading = true;
  bool _actionBusy = false;

  /// Whether the viewer has restricted this account, as far as this screen knows. The API never reports it
  /// (`RelationshipResponse` omits it on purpose), so it starts null — unknown, both actions offered — and is set
  /// only by a restrict or unrestrict made here. The restricted person's view of the viewer shows none of it.
  bool? _restricted;

  /// True when the profile came from the on-device LRU because the network was unreachable.
  bool _fromCache = false;

  bool get _isOwnRoute => widget.handle == null;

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
      final Profile profile;
      var fromCache = false;
      if (_isOwnRoute) {
        final me = services.session.me;
        if (me == null) throw StateError('No session');
        profile = me;
      } else {
        // Falls back to the small on-device cache of recently viewed profiles when offline, and says so.
        final result = await services.profiles.byHandleCached(widget.handle!);
        profile = Profile.fromJson(result.json);
        fromCache = result.fromCache;
      }

      final posts = await services.posts.byAuthor(profile.userId, limit: 20).catchError((_) => <Post>[]);

      Relationship? relationship;
      if (!profile.isSelf) {
        relationship = await services.social
            .relationship(profile.userId)
            .catchError((_) => const Relationship(
                  following: false,
                  followedBy: false,
                  friends: false,
                  closeFriend: false,
                  muted: false,
                ));
      }

      if (!mounted) return;
      setState(() {
        _profile = profile;
        _relationship = relationship;
        _posts = posts;
        _fromCache = fromCache;
        _loading = false;
      });
      services.analytics.record('profile_viewed', properties: {
        'targetUserId': profile.userId,
        'isOwn': profile.isSelf,
        'relationship': relationship == null
            ? null
            : relationship.friends
                ? 'FRIEND'
                : relationship.following
                    ? 'FOLLOWING'
                    : 'NONE',
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _runAction(Future<void> Function() action, {String? success}) async {
    setState(() => _actionBusy = true);
    try {
      await action();
      // Reloaded rather than patched: following an approval-required account produces a *pending request*
      // rather than a follow, and a local flip would show "Following" for a request nobody accepted.
      await _load();
      if (mounted && success != null) showMessage(context, success);
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _actionBusy = false);
    }
  }

  Future<void> _openOverflow() async {
    final profile = _profile;
    final relationship = _relationship;
    if (profile == null) return;
    final services = NexoraScope.of(context);
    final l10n = L10n.of(context);

    final action = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (profile.isSelf) ...[
              ListTile(
                leading: const Icon(Icons.edit_outlined),
                title: Text(l10n.profileEdit),
                onTap: () => Navigator.of(context).pop('edit'),
              ),
              ListTile(
                key: const Key('profile-menu-archive'),
                leading: const Icon(Icons.archive_outlined),
                title: Text(l10n.archivedPostsTitle),
                onTap: () => Navigator.of(context).pop('archive'),
              ),
              ListTile(
                leading: const Icon(Icons.settings_outlined),
                title: Text(l10n.settingsTitle),
                onTap: () => Navigator.of(context).pop('settings'),
              ),
              ListTile(
                leading: const Icon(Icons.logout),
                title: Text(l10n.actionSignOut),
                onTap: () => Navigator.of(context).pop('signOut'),
              ),
            ] else ...[
              if (relationship?.friends == true)
                ListTile(
                  leading: Icon(relationship!.closeFriend ? Icons.star : Icons.star_border),
                  title: Text(relationship.closeFriend
                      ? l10n.profileRemoveCloseFriend
                      : l10n.profileAddCloseFriend),
                  onTap: () => Navigator.of(context).pop('closeFriend'),
                ),
              ListTile(
                leading: Icon(
                  relationship?.muted == true ? Icons.volume_up_outlined : Icons.volume_off_outlined,
                ),
                title: Text(relationship?.muted == true ? l10n.actionUnmute : l10n.actionMute),
                subtitle: Text(l10n.postMenuMuteBody),
                onTap: () => Navigator.of(context).pop('mute'),
              ),
              if (_restricted != true)
                ListTile(
                  leading: const Icon(Icons.speaker_notes_off_outlined),
                  title: Text(l10n.profileRestrict),
                  subtitle: Text(l10n.profileRestrictBody),
                  onTap: () => Navigator.of(context).pop('restrict'),
                ),
              if (_restricted != false)
                ListTile(
                  leading: const Icon(Icons.speaker_notes_outlined),
                  title: Text(l10n.profileUnrestrict),
                  subtitle: Text(l10n.profileUnrestrictSubtitle),
                  onTap: () => Navigator.of(context).pop('unrestrict'),
                ),
              ListTile(
                leading: const Icon(Icons.block),
                title: Text(l10n.actionBlock),
                onTap: () => Navigator.of(context).pop('block'),
              ),
              ListTile(
                leading: const Icon(Icons.flag_outlined),
                title: Text(l10n.actionReport),
                onTap: () => Navigator.of(context).pop('report'),
              ),
            ],
          ],
        ),
      ),
    );
    if (action == null || !mounted) return;

    switch (action) {
      case 'edit':
        context.push('/profile/edit');
      case 'settings':
        context.push('/settings');
      case 'archive':
        context.push('/posts/archived');
      case 'signOut':
        final ok = await confirmDestructive(
          context,
          title: l10n.settingsHubSignOutTitle,
          message: l10n.settingsHubSignOutBody,
          confirmLabel: l10n.actionSignOut,
        );
        if (ok) await services.session.signOut();
      case 'closeFriend':
        await _runAction(() => relationship?.closeFriend == true
            ? services.social.removeCloseFriend(profile.userId)
            : services.social.addCloseFriend(profile.userId));
      case 'mute':
        await _runAction(
          () => relationship?.muted == true
              ? services.social.unmute(profile.userId)
              : services.social.mute(profile.userId),
          success: relationship?.muted == true ? l10n.profileUnmuted : l10n.profileMuted,
        );
      case 'restrict':
        final ok = await confirmDestructive(
          context,
          title: l10n.profileRestrictTitle(profile.title),
          message: l10n.profileRestrictConfirm,
          confirmLabel: l10n.profileRestrict,
        );
        if (!ok || !mounted) return;
        await _runAction(() async {
          await services.social.restrict(profile.userId);
          _restricted = true;
        }, success: l10n.profileRestricted);
      case 'unrestrict':
        final ok = await confirmDestructive(
          context,
          title: l10n.profileUnrestrictTitle(profile.title),
          message: l10n.profileUnrestrictConfirm,
          confirmLabel: l10n.profileUnrestrict,
        );
        if (!ok || !mounted) return;
        await _runAction(() async {
          await services.social.unrestrict(profile.userId);
          _restricted = false;
        }, success: l10n.profileUnrestricted);
      case 'block':
        final ok = await confirmDestructive(
          context,
          title: l10n.postBlockTitle(profile.title),
          message: l10n.postBlockBody(Brand.name),
          confirmLabel: l10n.actionBlock,
        );
        if (!ok || !mounted) return;
        try {
          await services.social.block(profile.userId);
          if (!mounted) return;
          showMessage(context, l10n.postBlocked);
          // The profile becomes a 404 for both parties, so staying on it would show an error screen.
          if (context.canPop()) {
            context.pop();
          } else {
            context.go('/feed');
          }
        } catch (error) {
          if (mounted) showMessage(context, describeError(error), isError: true);
        }
      case 'report':
        await showReportSheet(
          context,
          targetType: 'USER',
          targetId: profile.userId,
          subjectName: profile.title,
          sourceSurface: 'PROFILE',
        );
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final profile = _profile;

    return Scaffold(
      appBar: AppBar(
        title: Text(profile?.title ?? l10n.navProfile),
        actions: [
          if (_isOwnRoute)
            IconButton(
              onPressed: () => context.push('/settings'),
              icon: const Icon(Icons.settings_outlined),
              tooltip: l10n.settingsTitle,
            ),
          if (profile != null)
            IconButton(
              onPressed: _actionBusy ? null : _openOverflow,
              icon: const Icon(Icons.more_horiz),
              tooltip: l10n.postMoreOptions,
            ),
        ],
      ),
      body: _loading
          ? const SkeletonFeed(rows: 3)
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : profile == null
                  ? EmptyStateView(
                      title: l10n.profileUnavailableTitle,
                      message: l10n.profileUnavailableBody,
                      icon: Icons.person_off_outlined,
                    )
                  : DefaultTabController(
                      length: profileTabs.length,
                      child: NestedScrollView(
                        headerSliverBuilder: (context, _) => [
                          if (_fromCache)
                            SliverToBoxAdapter(
                              child: NoticeBanner(
                                message: l10n.profileSavedCopy,
                                icon: Icons.cloud_off_outlined,
                                actionLabel: l10n.actionRetry,
                                onAction: _load,
                              ),
                            ),
                          SliverToBoxAdapter(child: _header(context, profile)),
                          // Story highlights, gated server-side; draws nothing for an empty stranger's row.
                          SliverToBoxAdapter(
                            child: HighlightsRow(
                              key: ValueKey('highlights-${profile.userId}'),
                              userId: profile.userId,
                              isSelf: profile.isSelf,
                            ),
                          ),
                          SliverPersistentHeader(
                            pinned: true,
                            delegate: _TabBarHeader(
                              TabBar(
                                key: const Key('profile-tabs'),
                                isScrollable: profileTabs.length > 3,
                                tabs: [
                                  for (final tab in profileTabs)
                                    Tab(icon: Icon(tab.icon, size: 20), text: tab.label(l10n)),
                                ],
                              ),
                              context.colors.surface,
                            ),
                          ),
                        ],
                        body: TabBarView(
                          children: [
                            for (final tab in profileTabs)
                              switch (tab) {
                                ProfileTab.posts => _postsTab(context, profile),
                                ProfileTab.media => _ProfileMediaTab(key: ValueKey('media-${profile.userId}'), profile: profile),
                                ProfileTab.tagged => _ProfileTaggedTab(key: ValueKey('tagged-${profile.userId}'), profile: profile),
                                ProfileTab.reels => ProfileReelsTab(key: ValueKey('reels-${profile.userId}'), profile: profile),
                                ProfileTab.communities => ProfileCommunitiesTab(key: ValueKey('communities-${profile.userId}'), profile: profile),
                              },
                          ],
                        ),
                      ),
                    ),
    );
  }

  Widget _postsTab(BuildContext context, Profile profile) {
    final l10n = L10n.of(context);
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: EdgeInsets.zero,
        children: [
          if (_posts.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: Space.x40),
              child: EmptyStateView(
                title: l10n.profileNothingToShow,
                message: profile.isSelf ? l10n.profileOwnPostsEmpty : l10n.profileNothingToShowBody,
                icon: Icons.article_outlined,
              ),
            )
          else
            for (final post in _posts)
              PostCard(
                post: post,
                onChanged: () => setState(() {}),
                onRemoved: () => setState(() => _posts = _posts.where((p) => p.id != post.id).toList()),
                onEdited: (updated) => setState(() {
                  _posts = [for (final p in _posts) p.id == updated.id ? updated : p];
                }),
              ),
          const SizedBox(height: Space.x24),
        ],
      ),
    );
  }

  Widget _header(BuildContext context, Profile profile) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final relationship = _relationship;
    final handle = profile.handle ?? profile.userId;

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
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Avatar(label: profile.title, seed: profile.userId, size: 64),
              const SizedBox(width: Space.x16),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            profile.title,
                            style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700),
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        if (profile.verified) ...[
                          const SizedBox(width: Space.x6),
                          Icon(Icons.verified, size: 16, color: colors.accent),
                        ],
                      ],
                    ),
                    if (profile.handle != null)
                      Text(
                        '@${profile.handle}',
                        style: TextStyle(color: colors.textMuted, fontSize: 14),
                      ),
                    if (profile.relationshipLabel != null)
                      Padding(
                        padding: const EdgeInsetsDirectional.only(top: Space.x6),
                        child: Pill(label: profile.relationshipLabel!),
                      ),
                  ],
                ),
              ),
            ],
          ),
          if (profile.bio != null && profile.bio!.isNotEmpty) ...[
            const SizedBox(height: Space.x12),
            Text(profile.bio!, style: const TextStyle(fontSize: 14, height: 1.45)),
          ],
          const SizedBox(height: Space.x12),
          Wrap(
            spacing: Space.x16,
            runSpacing: Space.x6,
            children: [
              if (profile.pronouns != null && profile.pronouns!.isNotEmpty)
                _MetaChip(icon: Icons.badge_outlined, label: profile.pronouns!),
              if (profile.locationText != null && profile.locationText!.isNotEmpty)
                _MetaChip(icon: Icons.place_outlined, label: profile.locationText!),
              // V1074: the links list, in the owner's order; a server that predates it sends the website only.
              if (profile.links.isNotEmpty)
                for (var i = 0; i < profile.links.length; i++)
                  _WebsiteChip(
                    key: Key('profile-link-$i'),
                    url: profile.links[i].url,
                    label: profile.links[i].label,
                  )
              else if (profile.websiteUrl != null && profile.websiteUrl!.isNotEmpty)
                _WebsiteChip(key: const Key('profile-website'), url: profile.websiteUrl!),
              if (_visibleBirthday(profile) case final birthday?)
                _MetaChip(
                  key: const Key('profile-birthday'),
                  icon: Icons.cake_outlined,
                  label: l10n.profileBirthday(
                      formatBirthday(birthday, Localizations.localeOf(context).toLanguageTag())),
                ),
              if (profile.joinedAt != null)
                _MetaChip(
                  icon: Icons.calendar_today_outlined,
                  label: l10n.profileJoined(DateFormat.yMMMM(Localizations.localeOf(context).toLanguageTag())
                      .format(profile.joinedAt!.toLocal())),
                ),
            ],
          ),
          const SizedBox(height: Space.x16),
          Row(
            children: [
              _CountStat(
                label: l10n.profileFollowers,
                value: profile.followerCount,
                onTap: () => context.push('/u/$handle/followers'),
              ),
              _CountStat(
                label: l10n.profileFollowing,
                value: profile.followingCount,
                onTap: () => context.push('/u/$handle/following'),
              ),
              _CountStat(
                label: l10n.profileFriends,
                value: profile.friendCount,
                onTap: () => context.push('/u/$handle/friends'),
              ),
            ],
          ),
          const SizedBox(height: Space.x16),
          if (profile.isSelf)
            Row(
              children: [
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: () => context.push('/profile/edit'),
                    icon: const Icon(Icons.edit_outlined, size: 16),
                    label: Text(l10n.profileEdit),
                  ),
                ),
                const SizedBox(width: Space.x8),
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: () => context.push('/requests'),
                    icon: const Icon(Icons.person_add_alt_outlined, size: 16),
                    label: Text(l10n.requestsTitle),
                  ),
                ),
              ],
            )
          else
            _relationshipActions(context, profile, relationship),
        ],
      ),
    );
  }

  Widget _relationshipActions(BuildContext context, Profile profile, Relationship? relationship) {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    final following = relationship?.following ?? false;
    final friends = relationship?.friends ?? false;

    return Row(
      children: [
        Expanded(
          child: following
              ? OutlinedButton(
                  onPressed: _actionBusy
                      ? null
                      : () => _runAction(() => services.social.unfollow(profile.userId)),
                  child: Text(l10n.actionFollowing),
                )
              : FilledButton(
                  onPressed: _actionBusy
                      ? null
                      : () => _runAction(() async {
                            await services.social.follow(profile.userId);
                            services.analytics.record('follow_created', properties: {
                              'targetUserId': profile.userId,
                              'source': 'profile',
                            });
                          }),
                  child: Text(l10n.actionFollow),
                ),
        ),
        const SizedBox(width: Space.x8),
        Expanded(
          child: OutlinedButton(
            onPressed: _actionBusy
                ? null
                : friends
                    ? () async {
                        final ok = await confirmDestructive(
                          context,
                          title: l10n.profileRemoveFriendTitle,
                          message: l10n.profileRemoveFriendBody,
                          confirmLabel: l10n.actionRemove,
                        );
                        if (ok) await _runAction(() => services.social.unfriend(profile.userId));
                      }
                    : () => _runAction(
                          () async {
                            await services.social.sendFriendRequest(profile.userId);
                            services.analytics.record('friend_request_sent', properties: {
                              'targetUserId': profile.userId,
                              'source': 'profile',
                            });
                          },
                          success: l10n.profileRequestSent,
                        ),
            child: Text(friends ? l10n.profileFriends : l10n.actionAddFriend),
          ),
        ),
        const SizedBox(width: Space.x8),
        // The server decides whether this viewer may message, from the target's own privacy setting.
        // Hidden rather than shown-and-failing when they may not.
        if (profile.canMessage)
          OutlinedButton(
            onPressed: _actionBusy
                ? null
                : () async {
                    try {
                      final conversation = await services.messages.openDirect(profile.userId);
                      if (!context.mounted) return;
                      context.push('/messages/${conversation.id}');
                    } catch (error) {
                      if (context.mounted) {
                        showMessage(context, describeError(error), isError: true);
                      }
                    }
                  },
            style: OutlinedButton.styleFrom(minimumSize: const Size(kTapTarget, kTapTarget)),
            child: const Icon(Icons.mail_outline, size: 18),
          ),
      ],
    );
  }
}

/// A profile's website: tappable when it is an http(s) link, which shows where it goes and offers Open and Copy
/// (`showExternalLinkSheet`). Anything else stays plain text, never a link.
/// The birthday as this profile should show it, or null. The owner's own read always carries the year; it is
/// dropped here unless they chose to show it, so the owner sees what everybody else does.
ProfileBirthday? _visibleBirthday(Profile profile) {
  final birthday = profile.birthday;
  if (birthday == null) return null;
  return profile.isSelf && profile.showBirthYear != true ? birthday.withoutYear() : birthday;
}

/// One profile link (or the legacy website). Opened through the external-link sheet, which shows the real
/// address before leaving the app — a label is the owner's words and may not say where the link goes.
class _WebsiteChip extends StatelessWidget {
  const _WebsiteChip({super.key, required this.url, this.label});

  final String url;

  /// The owner's label, when they gave one; the address is shown otherwise.
  final String? label;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final shown = ProfileLink(url: url, label: label).display;
    final target = ExternalLinks.webLink(url);
    if (target == null) return _MetaChip(icon: Icons.link, label: shown);
    final hasLabel = label != null && label!.trim().isNotEmpty;
    return Semantics(
      link: true,
      label: hasLabel ? l10n.profileLinkSemantics(label!.trim(), url.trim()) : l10n.pageContactWebsiteLabel(url),
      hint: l10n.externalLinkOpenHint,
      excludeSemantics: true,
      child: InkWell(
        onTap: () => showExternalLinkSheet(context, target: target, shown: url.trim()),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 48),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.link, size: 13, color: context.colors.accentText),
              const SizedBox(width: Space.x4),
              Text(shown, style: TextStyle(color: context.colors.accentText, fontSize: 12)),
            ],
          ),
        ),
      ),
    );
  }
}

class _MetaChip extends StatelessWidget {
  const _MetaChip({super.key, required this.icon, required this.label});

  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(icon, size: 13, color: colors.textSubtle),
        const SizedBox(width: Space.x4),
        Text(label, style: TextStyle(color: colors.textMuted, fontSize: 12)),
      ],
    );
  }
}

class _CountStat extends StatelessWidget {
  const _CountStat({required this.label, required this.value, required this.onTap});

  final String label;
  final int? value;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final hidden = value == null;

    return Expanded(
      child: Semantics(
        button: !hidden,
        label: hidden ? L10n.of(context).profileCountHidden(label) : '${compactCount(value)} $label',
        child: InkWell(
          // Not tappable when hidden: the list behind it would be refused too, so offering the tap would
          // route to a 403 the user cannot do anything about.
          onTap: hidden ? null : onTap,
          borderRadius: BorderRadius.circular(Radii.md),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: Space.x6),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  hidden ? '—' : compactCount(value),
                  style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
                ),
                Text(
                  hidden ? '$label · ${L10n.of(context).profileHidden}' : label,
                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// The tabs a profile shows, in order: Posts (`GET /posts/by/{id}`), Media (`GET /posts/by/{id}/media`)
/// and Tagged (`GET /posts/tagged/{id}`). Each tab loads on its own the first time it is shown, so opening
/// a profile costs one list request rather than three.
enum ProfileTab {
  posts(Icons.view_agenda_outlined),
  media(Icons.grid_on_outlined),
  tagged(Icons.local_offer_outlined),
  reels(Icons.movie_outlined),
  communities(Icons.groups_outlined);

  const ProfileTab(this.icon);
  final IconData icon;

  String label(L10n l10n) => switch (this) {
        ProfileTab.posts => l10n.profilePosts,
        ProfileTab.media => l10n.profileTabMedia,
        ProfileTab.tagged => l10n.profileTabTagged,
        ProfileTab.reels => l10n.profileTabReels,
        ProfileTab.communities => l10n.profileTabCommunities,
      };
}

/// The tabs this build offers.
const profileTabs = ProfileTab.values;

/// Pins the profile's TabBar under the app bar while the header scrolls away.
class _TabBarHeader extends SliverPersistentHeaderDelegate {
  _TabBarHeader(this.tabBar, this.background);

  final TabBar tabBar;
  final Color background;

  @override
  double get minExtent => tabBar.preferredSize.height;

  @override
  double get maxExtent => tabBar.preferredSize.height;

  @override
  Widget build(BuildContext context, double shrinkOffset, bool overlapsContent) =>
      ColoredBox(color: background, child: tabBar);

  @override
  bool shouldRebuild(covariant _TabBarHeader oldDelegate) =>
      oldDelegate.tabBar != tabBar || oldDelegate.background != background;
}

/// Photos and videos from the author's posts, as a grid. Tapping one opens the full-screen viewer over
/// every item on the post, starting at the one tapped.
class _ProfileMediaTab extends StatelessWidget {
  const _ProfileMediaTab({super.key, required this.profile});

  final Profile profile;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final posts = NexoraScope.of(context).posts;
    return PagedListView<Post>(
      key: const PageStorageKey('profile-media'),
      pageSize: 24,
      loader: (cursor) async {
        final page = await posts.mediaByAuthor(profile.userId, cursor: cursor as String?);
        return PageResult(page.items.where((post) => post.hasMedia).toList(), nextCursor: page.nextCursor);
      },
      emptyTitle: l10n.profileMediaEmptyTitle,
      emptyMessage: profile.isSelf ? l10n.profileMediaEmptyOwn : l10n.profileMediaEmptyOther,
      emptyIcon: Icons.photo_library_outlined,
      itemBuilder: (context, post, index) => _MediaRow(post: post),
    );
  }
}

class _MediaRow extends StatelessWidget {
  const _MediaRow({required this.post});

  final Post post;

  @override
  Widget build(BuildContext context) {
    final prefix = 'profile-media-${post.id}';
    return Padding(
      padding: const EdgeInsetsDirectional.fromSTEB(Space.x12, Space.x6, Space.x12, Space.x6),
      child: PostMediaGrid(
        media: post.media,
        heroTagPrefix: prefix,
        onTap: (index) => context.push(
          '/media-viewer',
          extra: MediaViewerArgs(media: post.media, initialIndex: index, heroTagPrefix: prefix),
        ),
      ),
    );
  }
}

/// Posts the person has been tagged in, as full cards.
class _ProfileTaggedTab extends StatefulWidget {
  const _ProfileTaggedTab({super.key, required this.profile});

  final Profile profile;

  @override
  State<_ProfileTaggedTab> createState() => _ProfileTaggedTabState();
}

class _ProfileTaggedTabState extends State<_ProfileTaggedTab> {
  /// Held in state, so a rebuild keeps the loaded list rather than starting it over.
  final _list = GlobalKey<PagedListViewState<Post>>();

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final posts = NexoraScope.of(context).posts;
    final profile = widget.profile;
    final list = _list;
    return PagedListView<Post>(
      key: list,
      loader: (cursor) async {
        final page = await posts.taggedIn(profile.userId, cursor: cursor as String?);
        return PageResult(page.items, nextCursor: page.nextCursor);
      },
      emptyTitle: l10n.profileTaggedEmptyTitle,
      emptyMessage: profile.isSelf ? l10n.profileTaggedEmptyOwn : l10n.profileTaggedEmptyOther,
      emptyIcon: Icons.local_offer_outlined,
      itemBuilder: (context, post, index) => PostCard(
        post: post,
        onRemoved: () => list.currentState?.removeWhere((item) => item.id == post.id),
      ),
    );
  }
}
