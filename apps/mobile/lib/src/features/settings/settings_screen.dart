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

  @override
  void initState() {
    super.initState();
    _loadStatus();
  }

  Future<void> _loadStatus() async {
    try {
      final status = await NexoraScope.of(context).account.status();
      if (!mounted) return;
      setState(() => _status = status);
    } catch (_) {
      // Not fatal: the rest of settings works without it, and an error strip at the top of Settings
      // would imply the settings themselves failed to load.
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final services = NexoraScope.of(context);
    final me = services.session.me;
    final status = _status;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.settingsTitle)),
      body: ListView(
        children: [
          if (status != null && !status.inGoodStanding)
            _StandingCard(status: status),
          _HubSection(
            children: [
              ListTile(
                onTap: () => context.push('/profile/edit'),
                leading: const Icon(Icons.person_outline),
                title: Text(me?.title ?? l10n.settingsAccount),
                subtitle: Text(
                  me?.handle != null ? '@${me!.handle}' : l10n.settingsHubEditProfile,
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
                onTap: () async {
                  final ok = await confirmDestructive(
                    context,
                    title: l10n.settingsHubSignOutTitle,
                    message: l10n.settingsHubSignOutBody,
                    confirmLabel: l10n.actionSignOut,
                    cancelLabel: l10n.actionCancel,
                  );
                  if (ok) await services.session.signOut();
                },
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
          const SizedBox(height: Space.x32),
        ],
      ),
    );
  }
}

/// Keep the existing painted SettingsSection; its hub rows need an ink
/// surface inside that decoration, not the Scaffold behind it.
class _HubSection extends StatelessWidget {
  const _HubSection({this.title, required this.children});

  final String? title;
  final List<Widget> children;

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
  const _Row({required this.icon, required this.label, required this.route, this.subtitle});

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
          : Text(subtitle!, style: TextStyle(color: colors.textMuted, fontSize: 12)),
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
                  style: TextStyle(fontWeight: FontWeight.w600, color: colors.warning),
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
                child: Text(notice.reason!, style: const TextStyle(fontSize: 13, height: 1.4)),
              ),
          Padding(
            padding: const EdgeInsetsDirectional.only(top: Space.x8),
            child: TextButton(
              onPressed: () => context.push('/settings/standing'),
              style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
              child: Text(status.notices.any((notice) => notice.appealable)
                  ? l10n.standingReviewAndAppeal
                  : l10n.standingDetails),
            ),
          ),
        ],
      ),
    );
  }
}
