import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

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
          SettingsSection(
            children: [
              ListTile(
                onTap: () => context.push('/profile/edit'),
                leading: const Icon(Icons.person_outline),
                title: Text(me?.title ?? l10n.settingsAccount),
                subtitle: Text(
                  me?.handle != null ? '@${me!.handle}' : 'Edit your profile',
                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                ),
                trailing: const Icon(Icons.chevron_right),
              ),
            ],
          ),
          SettingsSection(
            title: 'Account',
            children: [
              _Row(
                icon: Icons.lock_outline,
                label: l10n.settingsPrivacy,
                subtitle: 'Who can see, follow, message and tag you',
                route: '/settings/privacy',
              ),
              _Row(
                icon: Icons.security,
                label: l10n.settingsSecurity,
                subtitle: 'Password, two-factor, passkeys, sign-in history',
                route: '/settings/security',
              ),
              _Row(
                icon: Icons.devices,
                label: l10n.settingsSessions,
                subtitle: 'See and end signed-in sessions',
                route: '/settings/sessions',
              ),
              _Row(
                icon: Icons.notifications_none,
                label: l10n.settingsNotifications,
                route: '/settings/notifications',
              ),
              _Row(
                icon: Icons.block,
                label: l10n.settingsBlocked,
                route: '/settings/blocked',
              ),
            ],
          ),
          SettingsSection(
            title: 'This device',
            children: [
              _Row(
                icon: Icons.palette_outlined,
                label: l10n.settingsAppearance,
                route: '/settings/appearance',
              ),
              _Row(
                icon: Icons.accessibility_new,
                label: l10n.settingsAccessibility,
                subtitle: 'Text size and motion',
                route: '/settings/accessibility',
              ),
            ],
          ),
          SettingsSection(
            title: 'Your data',
            children: [
              _Row(
                icon: Icons.download_outlined,
                label: l10n.settingsData,
                subtitle: 'Download a copy of your data',
                route: '/settings/data',
              ),
              _Row(
                icon: Icons.info_outline,
                label: 'About',
                route: '/settings/about',
              ),
            ],
          ),
          SettingsSection(
            children: [
              ListTile(
                onTap: () async {
                  final ok = await confirmDestructive(
                    context,
                    title: 'Sign out?',
                    message: 'You\u2019ll need your password to sign back in.',
                    confirmLabel: l10n.actionSignOut,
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
                  'Deactivate or delete account',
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

/// Live enforcement against the account, with the appeal route.
class _StandingCard extends StatelessWidget {
  const _StandingCard({required this.status});

  final AccountStatus status;

  @override
  Widget build(BuildContext context) {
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
                  'Your account is limited',
                  style: TextStyle(fontWeight: FontWeight.w600, color: colors.warning),
                ),
              ),
            ],
          ),
          const SizedBox(height: Space.x8),
          if (status.restrictions.isNotEmpty)
            for (final restriction in status.restrictions)
              Padding(
                padding: const EdgeInsets.only(bottom: 2),
                child: Text(
                  restriction.expiresAt == null
                      ? '• ${_capabilityLabel(restriction.capability)}'
                      : '• ${_capabilityLabel(restriction.capability)} until '
                          '${restriction.expiresAt!.toLocal().toString().split('.').first}',
                  style: const TextStyle(fontSize: 13, height: 1.4),
                ),
              ),
          for (final notice in status.notices)
            if (notice.reason != null)
              Padding(
                padding: const EdgeInsets.only(top: Space.x8),
                child: Text(notice.reason!, style: const TextStyle(fontSize: 13, height: 1.4)),
              ),
          if (status.notices.any((notice) => notice.appealable))
            Padding(
              padding: const EdgeInsets.only(top: Space.x8),
              child: TextButton(
                onPressed: () => showMessage(
                  context,
                  // Honest about where the appeal can be filed. The endpoint exists; the mobile form does
                  // not yet, and inventing a button that goes nowhere would be worse than saying so.
                  'Appeals can be filed from the web app for now.',
                ),
                style: TextButton.styleFrom(visualDensity: VisualDensity.compact),
                child: const Text('How to appeal'),
              ),
            ),
        ],
      ),
    );
  }

  static String _capabilityLabel(String capability) => switch (capability) {
        'POST_CREATE' => 'You cannot post',
        'COMMENT_CREATE' => 'You cannot comment',
        'MESSAGE_SEND' => 'You cannot send messages',
        'REACTION_CREATE' => 'You cannot react',
        'FOLLOW_CREATE' => 'You cannot follow accounts',
        'MEDIA_UPLOAD' => 'You cannot upload media',
        _ => capability
            .split('_')
            .map((word) => word.isEmpty
                ? word
                : '${word[0]}${word.substring(1).toLowerCase()}')
            .join(' '),
      };
}
