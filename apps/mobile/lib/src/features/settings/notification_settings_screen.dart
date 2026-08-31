import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// Notification preferences, per category and per channel.
///
/// **A channel the deployment cannot deliver on is disabled and says why.** `pushAvailable` and
/// `emailAvailable` come from the server; there is no push provider or device-token endpoint in this
/// backend today, so a push toggle that appeared to work would be the worst kind of fake affordance —
/// somebody would rely on it for a security alert.
class NotificationSettingsScreen extends StatefulWidget {
  const NotificationSettingsScreen({super.key});

  @override
  State<NotificationSettingsScreen> createState() => _NotificationSettingsScreenState();
}

class _NotificationSettingsScreenState extends State<NotificationSettingsScreen> {
  NotificationPreferences? _preferences;
  Object? _error;
  bool _loading = true;
  bool _saving = false;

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
    try {
      final preferences = await NexoraScope.of(context).account.notificationPreferences();
      if (!mounted) return;
      setState(() {
        _preferences = preferences;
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

  Future<void> _setPreviewMode(String? value) async {
    if (value == null) return;
    setState(() => _saving = true);
    try {
      final updated =
          await NexoraScope.of(context).account.updateNotificationPreferences(previewMode: value);
      if (!mounted) return;
      setState(() {
        _preferences = updated;
        _saving = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _saving = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _toggle(NotificationCategoryPreference category, String channel, bool value) async {
    setState(() => _saving = true);
    try {
      final updated = await NexoraScope.of(context).account.updateNotificationPreferences(
        categories: {
          category.category: {
            'inApp': channel == 'inApp' ? value : category.inApp,
            'push': channel == 'push' ? value : category.push,
            'email': channel == 'email' ? value : category.email,
          },
        },
      );
      if (!mounted) return;
      setState(() {
        _preferences = updated;
        _saving = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _saving = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final preferences = _preferences;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.settingsNotifications)),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : preferences == null
                  ? const EmptyStateView(
                      title: 'Unavailable',
                      message: 'Notification settings could not be loaded.',
                    )
                  : RefreshIndicator(
                      onRefresh: _load,
                      child: ListView(
                        children: [
                          if (!preferences.pushAvailable)
                            NoticeBanner(
                              message: l10n.settingsPushUnavailable,
                              icon: Icons.notifications_off_outlined,
                            ),
                          if (!preferences.emailAvailable)
                            NoticeBanner(
                              message: l10n.settingsEmailUnavailable,
                              icon: Icons.mail_outline,
                            ),
                          Padding(
                            padding: const EdgeInsets.fromLTRB(
                                Space.x16, Space.x16, Space.x16, Space.x4),
                            child: Row(
                              children: [
                                const Expanded(child: SizedBox.shrink()),
                                _ChannelHeader(label: 'App', enabled: true),
                                _ChannelHeader(label: 'Push', enabled: preferences.pushAvailable),
                                _ChannelHeader(label: 'Email', enabled: preferences.emailAvailable),
                              ],
                            ),
                          ),
                          for (final category in preferences.categories)
                            _CategoryRow(
                              category: category,
                              pushAvailable: preferences.pushAvailable,
                              emailAvailable: preferences.emailAvailable,
                              enabled: !_saving,
                              onToggle: (channel, value) => _toggle(category, channel, value),
                            ),
                          SettingsSection(
                            title: 'Previews',
                            footnote: 'Controls how much a notification reveals before you unlock '
                                'your phone.',
                            children: [
                              RadioGroup<String>(
                                groupValue: preferences.previewMode ?? 'FULL',
                                onChanged: (value) {
                                  if (_saving) return;
                                  _setPreviewMode(value);
                                },
                                child: Column(
                                  children: [
                                    for (final mode in const [
                                      ('FULL', 'Show sender and message'),
                                      ('SENDER_ONLY', 'Show sender only'),
                                      ('HIDDEN', 'Show nothing'),
                                    ])
                                      RadioListTile<String>(
                                        value: mode.$1,
                                        title:
                                            Text(mode.$2, style: const TextStyle(fontSize: 14)),
                                      ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                          if (preferences.hasQuietHours)
                            SettingsSection(
                              title: l10n.settingsQuietHours,
                              children: [
                                ListTile(
                                  leading: const Icon(Icons.bedtime_outlined),
                                  title: Text(
                                    '${preferences.quietHoursStart}:00 – ${preferences.quietHoursEnd}:00',
                                    style: const TextStyle(fontSize: 14),
                                  ),
                                  subtitle: Text(
                                    'Notifications are held during these hours',
                                    style: TextStyle(color: colors.textMuted, fontSize: 12),
                                  ),
                                  trailing: TextButton(
                                    onPressed: _saving
                                        ? null
                                        : () async {
                                            final account = NexoraScope.of(context).account;
                                            try {
                                              final updated =
                                                  await account.updateNotificationPreferences(
                                                      clearQuietHours: true);
                                              if (mounted) {
                                                setState(() => _preferences = updated);
                                              }
                                            } catch (error) {
                                              if (context.mounted) {
                                                showMessage(context, describeError(error),
                                                    isError: true);
                                              }
                                            }
                                          },
                                    child: const Text('Turn off'),
                                  ),
                                ),
                              ],
                            ),
                          const SizedBox(height: Space.x32),
                        ],
                      ),
                    ),
    );
  }
}

class _ChannelHeader extends StatelessWidget {
  const _ChannelHeader({required this.label, required this.enabled});

  final String label;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return SizedBox(
      width: 56,
      child: Text(
        label,
        textAlign: TextAlign.center,
        style: TextStyle(
          fontSize: 10,
          fontWeight: FontWeight.w600,
          letterSpacing: 0.4,
          color: enabled ? colors.textSubtle : colors.border,
        ),
      ),
    );
  }
}

class _CategoryRow extends StatelessWidget {
  const _CategoryRow({
    required this.category,
    required this.pushAvailable,
    required this.emailAvailable,
    required this.enabled,
    required this.onToggle,
  });

  final NotificationCategoryPreference category;
  final bool pushAvailable;
  final bool emailAvailable;
  final bool enabled;
  final void Function(String channel, bool value) onToggle;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: Space.x16, vertical: Space.x4),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      child: Row(
        children: [
          Expanded(
            child: Text(_label(category.category), style: const TextStyle(fontSize: 14)),
          ),
          _Check(
            value: category.inApp,
            enabled: enabled,
            semanticLabel: '${_label(category.category)} in app',
            onChanged: (value) => onToggle('inApp', value),
          ),
          _Check(
            value: category.push,
            // Disabled rather than hidden, so the column stays aligned and the reason is discoverable
            // from the banner above rather than from an inexplicable gap.
            enabled: enabled && pushAvailable,
            semanticLabel: '${_label(category.category)} push',
            onChanged: (value) => onToggle('push', value),
          ),
          _Check(
            value: category.email,
            enabled: enabled && emailAvailable,
            semanticLabel: '${_label(category.category)} email',
            onChanged: (value) => onToggle('email', value),
          ),
        ],
      ),
    );
  }

  static String _label(String category) => switch (category) {
        'FOLLOW' => 'New followers',
        'FRIEND_REQUEST' => 'Friend requests',
        'FRIEND_ACCEPTED' => 'Accepted friend requests',
        'REACTION' => 'Reactions',
        'COMMENT' => 'Comments',
        'REPLY' => 'Replies',
        'MENTION' => 'Mentions',
        'TAG' => 'Tags',
        'REPOST' => 'Reposts',
        'MESSAGE' => 'Messages',
        'GROUP_INVITE' => 'Community invitations',
        'COMMUNITY_INVITE' => 'Community invitations',
        'EVENT_REMINDER' => 'Event reminders',
        'EVENT_INVITE' => 'Event invitations',
        'PAGE_ACTIVITY' => 'Page activity',
        'CREATOR_UPDATE' => 'Creator updates',
        'SECURITY_ALERT' => 'Security alerts',
        'MODERATION' => 'Content decisions',
        _ => category
            .split('_')
            .map((word) => word.isEmpty
                ? word
                : '${word[0]}${word.substring(1).toLowerCase()}')
            .join(' '),
      };
}

class _Check extends StatelessWidget {
  const _Check({
    required this.value,
    required this.enabled,
    required this.onChanged,
    required this.semanticLabel,
  });

  final bool value;
  final bool enabled;
  final void Function(bool value) onChanged;
  final String semanticLabel;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: 56,
      child: Semantics(
        label: semanticLabel,
        child: Checkbox(
          value: value,
          onChanged: enabled ? (next) => onChanged(next ?? false) : null,
        ),
      ),
    );
  }
}
