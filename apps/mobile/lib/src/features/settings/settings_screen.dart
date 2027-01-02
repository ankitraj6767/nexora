import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';
import 'standing_screen.dart';
import '../../theme/brand.dart';

/// The settings hub.
///
/// Also where account standing surfaces. An account that cannot comment should be **told** that, with the
/// reason and the expiry and a route to appeal, rather than discovering it as a comment box that refuses
/// to work — which is what happens when enforcement is invisible to the person it applies to.
class SettingsScreen extends StatefulWidget {
  const SettingsScreen({super.key});

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  AccountStatus? _status;
  final _search = TextEditingController();
  final _searchFocus = FocusNode();
  late final Services _services;
  String? _scopeOwner;
  late int _scopeSession;
  int _statusSequence = 0;
  StreamSubscription<void>? _credentials;

  bool get _ownsScope =>
      _scopeOwner != null &&
      _scopeOwner == _services.session.profileCacheOwner &&
      _scopeSession == _services.api.sessionGeneration;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scopeOwner = _services.session.profileCacheOwner;
    _scopeSession = _services.api.sessionGeneration;
    _services.session.addListener(_syncScope);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _syncScope(),
    );
    _loadStatus();
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncScope);
    _credentials?.cancel();
    _search.dispose();
    _searchFocus.dispose();
    super.dispose();
  }

  void _syncScope() {
    final owner = _services.session.profileCacheOwner;
    final session = _services.api.sessionGeneration;
    if (!mounted || (owner == _scopeOwner && session == _scopeSession)) return;
    _scopeOwner = owner;
    _scopeSession = session;
    _statusSequence++;
    _search.clear();
    setState(() => _status = null);
    if (owner != null) _loadStatus();
  }

  Future<void> _loadStatus() async {
    if (!_ownsScope) return;
    final sequence = ++_statusSequence;
    try {
      final status = await _services.account.status();
      if (!mounted || !_ownsScope || sequence != _statusSequence) return;
      setState(() => _status = status);
    } catch (_) {
      // The rest of settings works without the standing receipt.
    }
  }

  void _clearSearch() {
    _search.clear();
    setState(() {});
    _searchFocus.requestFocus();
  }

  Future<void> _signOut() async {
    if (!_ownsScope) return;
    final owner = _scopeOwner;
    final session = _scopeSession;
    final words = L10n.of(context);
    final ok = await confirmDestructive(
      context,
      title: words.settingsHubSignOutTitle,
      message: words.settingsHubSignOutBody,
      confirmLabel: words.actionSignOut,
      cancelLabel: words.actionCancel,
    );
    if (ok &&
        mounted &&
        _ownsScope &&
        owner == _scopeOwner &&
        session == _scopeSession) {
      await _services.session.signOut();
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final me = _ownsScope ? _services.session.me : null;
    final status = _ownsScope ? _status : null;
    final query = _search.text.trim().toLowerCase();
    final sections = <_HubSection>[
      _HubSection(
        searchTerms: [l10n.settingsHubEditProfile, l10n.settingsAccount],
        children: [
          ListTile(
            onTap: () => context.push('/profile/edit'),
            leading: const Icon(Icons.person_outline),
            title: Text(me?.title ?? l10n.settingsAccount),
            subtitle: Text(
              me?.handle != null
                  ? '@${me!.handle}'
                  : l10n.settingsHubEditProfile,
              style: TextStyle(color: colors.textMuted, fontSize: 12),
            ),
            trailing: const Icon(Icons.chevron_right),
          ),
        ],
      ),
      _HubSection(
        title: l10n.settingsAccount,
        children: [
          _Row(
            icon: Icons.manage_accounts_outlined,
            label: l10n.accountScreenTitle,
            subtitle: l10n.accountRowSubtitle,
            route: '/settings/account',
          ),
          _Row(
            icon: Icons.alternate_email,
            label: l10n.handleTitle,
            subtitle: me?.handle != null ? '@${me!.handle}' : null,
            route: '/settings/username',
          ),
          _Row(
            icon: Icons.interests_outlined,
            label: l10n.interestsTitle,
            subtitle: l10n.interestsRowSubtitle,
            route: '/settings/interests',
          ),
          _Row(
            icon: Icons.tag,
            label: l10n.followedHashtagsTitle,
            subtitle: l10n.followedHashtagsSubtitle,
            route: '/settings/followed-hashtags',
          ),
          _Row(
            icon: Icons.person_add_alt_1_outlined,
            label: l10n.invitesTitle,
            subtitle: l10n.invitesRowSubtitle(Brand.name),
            route: '/settings/invites',
          ),
          _Row(
            icon: Icons.schedule,
            label: l10n.scheduledPostsTitle,
            subtitle: l10n.scheduledPostsRowSubtitle,
            route: '/posts/scheduled',
          ),
          _Row(
            icon: Icons.archive_outlined,
            label: l10n.archivedPostsTitle,
            subtitle: l10n.archivedPostsRowSubtitle,
            route: '/posts/archived',
          ),
          _Row(
            icon: Icons.lock_outline,
            label: l10n.settingsPrivacy,
            subtitle: l10n.settingsHubPrivacySubtitle,
            route: '/settings/privacy',
          ),
          _Row(
            icon: Icons.comment_outlined,
            label: l10n.commentControlsTitle,
            subtitle: l10n.commentControlsSubtitle,
            route: '/settings/comment-controls',
          ),
          _Row(
            icon: Icons.security,
            label: l10n.settingsSecurity,
            subtitle: l10n.settingsHubSecuritySubtitle,
            route: '/settings/security',
          ),
          _Row(
            icon: Icons.devices,
            label: l10n.settingsSessions,
            subtitle: l10n.settingsHubSessionsSubtitle,
            route: '/settings/sessions',
          ),
          _Row(
            icon: Icons.notifications_none,
            label: l10n.settingsNotifications,
            route: '/settings/notifications',
          ),
          _Row(
            icon: Icons.translate,
            label: l10n.languageRegionTitle,
            subtitle: l10n.languageRegionRowSubtitle,
            route: '/settings/language',
          ),
          _Row(
            icon: Icons.volume_off_outlined,
            label: l10n.mutedWordsTitle,
            subtitle: l10n.mutedWordsRowSubtitle,
            route: '/settings/muted-words',
          ),
          _Row(
            icon: Icons.shield_outlined,
            label: l10n.interactionLimitsTitle,
            subtitle: l10n.interactionLimitsRowSubtitle,
            route: '/settings/interaction-limits',
          ),
          _Row(
            icon: Icons.block,
            label: l10n.settingsBlocked,
            route: '/settings/blocked',
          ),
          _Row(
            icon: Icons.volume_off_outlined,
            label: l10n.settingsMutedAccounts,
            subtitle: l10n.settingsMutedAccountsSubtitle,
            route: '/settings/muted',
          ),
          _Row(
            icon: Icons.speaker_notes_off_outlined,
            label: l10n.settingsRestrictedAccounts,
            subtitle: l10n.settingsRestrictedAccountsSubtitle,
            route: '/settings/restricted',
          ),
          _Row(
            icon: Icons.star_border,
            label: l10n.settingsCloseFriends,
            subtitle: l10n.settingsCloseFriendsSubtitle,
            route: '/settings/close-friends',
          ),
          _Row(
            icon: Icons.gavel_outlined,
            label: l10n.standingTitle,
            subtitle: l10n.standingRowSubtitle,
            route: '/settings/standing',
          ),
          _Row(
            icon: Icons.flag_outlined,
            label: l10n.reportHistoryTitle,
            subtitle: l10n.reportHistorySubtitle,
            route: '/settings/reports',
          ),
        ],
      ),
      _HubSection(
        title: l10n.settingsThisDevice,
        children: [
          _Row(
            icon: Icons.palette_outlined,
            label: l10n.settingsAppearance,
            route: '/settings/appearance',
          ),
          _Row(
            icon: Icons.accessibility_new,
            label: l10n.settingsAccessibility,
            subtitle: l10n.settingsHubAccessibilitySubtitle,
            route: '/settings/accessibility',
          ),
          _Row(
            icon: Icons.data_saver_on_outlined,
            label: l10n.dataSaverTitle,
            subtitle: l10n.dataSaverHubSubtitle,
            route: '/settings/data-saver',
          ),
        ],
      ),
      _HubSection(
        title: l10n.settingsData,
        children: [
          _Row(
            icon: Icons.download_outlined,
            label: l10n.settingsData,
            subtitle: l10n.settingsHubDataSubtitle,
            route: '/settings/data',
          ),
          _Row(
            icon: Icons.info_outline,
            label: l10n.aboutScreenTitle,
            route: '/settings/about',
          ),
        ],
      ),
      _HubSection(
        children: [
          ListTile(
            onTap: _ownsScope ? _signOut : null,
            leading: Icon(Icons.logout, color: colors.text),
            title: Text(l10n.actionSignOut),
          ),
          ListTile(
            onTap: () => context.push('/settings/delete'),
            leading: Icon(Icons.no_accounts_outlined, color: colors.danger),
            title: Text(
              l10n.settingsHubDeactivateOrDelete,
              style: TextStyle(color: colors.danger),
            ),
          ),
        ],
      ),
    ];
    final matching = <Widget>[
      if (status != null &&
          !status.inGoodStanding &&
          _matches(query, [l10n.standingTitle, l10n.standingRowSubtitle]))
        _StandingCard(status: status),
      for (final section in sections)
        if (section.matching(query).isNotEmpty)
          _HubSection(title: section.title, children: section.matching(query)),
    ];

    return Scaffold(
      appBar: AppBar(title: Text(l10n.settingsTitle)),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(
              Space.x16,
              Space.x8,
              Space.x16,
              Space.x8,
            ),
            child: TextField(
              key: const Key('settings-hub-search'),
              controller: _search,
              focusNode: _searchFocus,
              textInputAction: TextInputAction.search,
              onChanged: (_) => setState(() {}),
              onSubmitted: (_) => _searchFocus.unfocus(),
              decoration: InputDecoration(
                labelText: l10n.settingsSearchLabel,
                prefixIcon: const Icon(Icons.search),
                suffixIcon: _search.text.isEmpty
                    ? null
                    : IconButton(
                        key: const Key('settings-hub-clear-search'),
                        tooltip: l10n.settingsSearchClear,
                        onPressed: _clearSearch,
                        icon: const Icon(Icons.close),
                      ),
              ),
            ),
          ),
          Expanded(
            child: matching.isEmpty
                ? EmptyStateView(
                    title: l10n.settingsSearchEmptyTitle,
                    message: l10n.settingsSearchEmptyBody,
                    icon: Icons.search_off,
                    action: TextButton(
                      onPressed: _clearSearch,
                      child: Text(l10n.settingsSearchClear),
                    ),
                  )
                : ListView(
                    key: const Key('settings-hub-list'),
                    children: [
                      ...matching,
                      const SizedBox(height: Space.x32),
                    ],
                  ),
          ),
        ],
      ),
    );
  }
}

bool _matches(String query, List<String?> terms) {
  if (query.isEmpty) return true;
  final haystack = terms.whereType<String>().join(' ').toLowerCase();
  return query.split(RegExp(r'\s+')).every(haystack.contains);
}

/// Keep the existing painted SettingsSection; its hub rows need an ink
/// surface inside that decoration, not the Scaffold behind it.
class _HubSection extends StatelessWidget {
  const _HubSection({
    this.title,
    required this.children,
    this.searchTerms = const [],
  });

  final String? title;
  final List<Widget> children;
  final List<String> searchTerms;

  List<Widget> matching(String query) => [
    for (final child in children)
      if (_matches(query, [
        title,
        ...searchTerms,
        if (child is _Row) ...[child.label, child.subtitle],
        if (child is ListTile) ...[
          if (child.title is Text) (child.title as Text).data,
          if (child.subtitle is Text) (child.subtitle as Text).data,
        ],
      ]))
        child,
  ];

  @override
  Widget build(BuildContext context) => SettingsSection(
    title: title,
    children: [
      Material(
        type: MaterialType.transparency,
        child: Column(children: children),
      ),
    ],
  );
}

class _Row extends StatelessWidget {
  const _Row({
    required this.icon,
    required this.label,
    required this.route,
    this.subtitle,
  });

  final IconData icon;
  final String label;
  final String route;
  final String? subtitle;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return ListTile(
      onTap: () => context.push(route),
      leading: Icon(icon),
      title: Text(label),
      subtitle: subtitle == null
          ? null
          : Text(
              subtitle!,
              style: TextStyle(color: colors.textMuted, fontSize: 12),
            ),
      trailing: const Icon(Icons.chevron_right),
    );
  }
}

/// Live enforcement against the account, with the way into the appeal form.
class _StandingCard extends StatelessWidget {
  const _StandingCard({required this.status});

  final AccountStatus status;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Container(
      margin: const EdgeInsets.all(Space.x16),
      padding: const EdgeInsets.all(Space.x16),
      decoration: BoxDecoration(
        color: colors.warningSubtle,
        borderRadius: BorderRadius.circular(Radii.lg),
        border: Border.all(color: colors.warning.withValues(alpha: 0.4)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.gavel_outlined, size: 18, color: colors.warning),
              const SizedBox(width: Space.x8),
              Expanded(
                child: Text(
                  l10n.standingLimited,
                  style: TextStyle(
                    fontWeight: FontWeight.w600,
                    color: colors.warning,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: Space.x8),
          for (final restriction in status.restrictions)
            Padding(
              padding: const EdgeInsetsDirectional.only(bottom: 2),
              child: Text(
                restriction.expiresAt == null
                    ? '• ${capabilityLabel(l10n, restriction.capability)}'
                    : '• ${l10n.standingRestrictionUntil(capabilityLabel(l10n, restriction.capability), formatDay(context, restriction.expiresAt!))}',
                style: const TextStyle(fontSize: 13, height: 1.4),
              ),
            ),
          for (final notice in status.notices)
            if (notice.reason != null)
              Padding(
                padding: const EdgeInsetsDirectional.only(top: Space.x8),
                child: Text(
                  notice.reason!,
                  style: const TextStyle(fontSize: 13, height: 1.4),
                ),
              ),
          Padding(
            padding: const EdgeInsetsDirectional.only(top: Space.x8),
            child: TextButton(
              onPressed: () => context.push('/settings/standing'),
              style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
              child: Text(
                status.notices.any((notice) => notice.appealable)
                    ? l10n.standingReviewAndAppeal
                    : l10n.standingDetails,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
