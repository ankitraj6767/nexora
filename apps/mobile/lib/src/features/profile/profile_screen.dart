import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/post.dart';
import '../../models/profile.dart';
import '../../models/user_summary.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';
import '../home/post_card.dart';
import '../moderation/report_sheet.dart';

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
      if (_isOwnRoute) {
        final me = services.session.me;
        if (me == null) throw StateError('No session');
        profile = me;
      } else {
        final json = await services.profiles.byHandle(widget.handle!);
        profile = Profile.fromJson(json);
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
        _loading = false;
      });
      services.analytics.record('profile_viewed', properties: {'userId': profile.userId});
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
                      ? 'Remove from close friends'
                      : 'Add to close friends'),
                  onTap: () => Navigator.of(context).pop('closeFriend'),
                ),
              ListTile(
                leading: Icon(
                  relationship?.muted == true ? Icons.volume_up_outlined : Icons.volume_off_outlined,
                ),
                title: Text(relationship?.muted == true ? l10n.actionUnmute : l10n.actionMute),
                subtitle: const Text('You stop seeing them. They aren\u2019t told.'),
                onTap: () => Navigator.of(context).pop('mute'),
              ),
              ListTile(
                leading: const Icon(Icons.speaker_notes_off_outlined),
                title: const Text('Restrict'),
                subtitle: const Text('Their comments on your posts become visible only to them.'),
                onTap: () => Navigator.of(context).pop('restrict'),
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
      case 'signOut':
        final ok = await confirmDestructive(
          context,
          title: 'Sign out?',
          message: 'You\u2019ll need your password to sign back in.',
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
          success: relationship?.muted == true ? 'Unmuted' : 'Muted',
        );
      case 'restrict':
        await _runAction(() => services.social.restrict(profile.userId), success: 'Restricted');
      case 'block':
        final ok = await confirmDestructive(
          context,
          title: 'Block ${profile.title}?',
          message: 'You won\u2019t see each other anywhere on Nexora. This also removes any follows '
              'between you, and unblocking does not restore them.',
          confirmLabel: l10n.actionBlock,
        );
        if (!ok || !mounted) return;
        try {
          await services.social.block(profile.userId);
          if (!mounted) return;
          showMessage(context, 'Blocked');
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
              tooltip: 'More options',
            ),
        ],
      ),
      body: _loading
          ? const SkeletonFeed(rows: 3)
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : profile == null
                  ? EmptyStateView(
                      title: 'Profile unavailable',
                      message: 'This account may not exist, or you may not have access to it.',
                      icon: Icons.person_off_outlined,
                    )
                  : RefreshIndicator(
                      onRefresh: _load,
                      child: ListView(
                        children: [
                          _header(context, profile),
                          if (_posts.isEmpty)
                            Padding(
                              padding: const EdgeInsets.symmetric(vertical: Space.x40),
                              child: EmptyStateView(
                                title: l10n.profileNothingToShow,
                                message: profile.isSelf
                                    ? 'Your posts will appear here.'
                                    : l10n.profileNothingToShowBody,
                                icon: Icons.article_outlined,
                              ),
                            )
                          else
                            for (final post in _posts)
                              PostCard(
                                post: post,
                                onChanged: () => setState(() {}),
                                onRemoved: () =>
                                    setState(() => _posts = _posts.where((p) => p.id != post.id).toList()),
                              ),
                          const SizedBox(height: Space.x24),
                        ],
                      ),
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
                        padding: const EdgeInsets.only(top: Space.x6),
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
              if (profile.websiteUrl != null && profile.websiteUrl!.isNotEmpty)
                _MetaChip(icon: Icons.link, label: profile.websiteUrl!),
              if (profile.joinedAt != null)
                _MetaChip(icon: Icons.calendar_today_outlined, label: 'Joined ${shortDate(profile.joinedAt)}'),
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
                      : () => _runAction(() => services.social.follow(profile.userId)),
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
                          title: 'Remove friend?',
                          message: 'You can send another request later.',
                          confirmLabel: l10n.actionRemove,
                        );
                        if (ok) await _runAction(() => services.social.unfriend(profile.userId));
                      }
                    : () => _runAction(
                          () => services.social.sendFriendRequest(profile.userId),
                          success: l10n.profileRequestSent,
                        ),
            child: Text(friends ? 'Friends' : l10n.actionAddFriend),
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

class _MetaChip extends StatelessWidget {
  const _MetaChip({required this.icon, required this.label});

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
        label: hidden ? '$label hidden' : '${compactCount(value)} $label',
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
