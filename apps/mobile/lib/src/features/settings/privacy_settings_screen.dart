import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// Privacy settings, rendered from the **server's** catalogue.
///
/// Keys, allowed values and defaults all come from `GET /privacy/settings`. Nothing is hardcoded, and that
/// is not laziness — a hardcoded client list either offers a control the server does not honour or hides
/// one it does, and both are worse than a generic renderer.
///
/// **No optimistic updates here, deliberately.** Everywhere else in this app a safe action flips locally
/// and reconciles; a privacy control must not, because the server may floor a change (a minor's account
/// cannot loosen certain settings) and showing the requested value would tell somebody their profile is
/// more private than it is. The screen renders the server's answer, always.
class PrivacySettingsScreen extends StatefulWidget {
  const PrivacySettingsScreen({super.key});

  @override
  State<PrivacySettingsScreen> createState() => _PrivacySettingsScreenState();
}

class _PrivacySettingsScreenState extends State<PrivacySettingsScreen> {
  PrivacySettings? _settings;
  Object? _error;
  bool _loading = true;
  final _saving = <String>{};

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
      final settings = await NexoraScope.of(context).account.privacySettings();
      if (!mounted) return;
      setState(() {
        _settings = settings;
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

  Future<void> _change(PrivacySetting setting, String value) async {
    if (value == setting.value) return;
    setState(() => _saving.add(setting.key));
    try {
      final updated =
          await NexoraScope.of(context).account.updatePrivacy({setting.key: value});
      if (!mounted) return;
      setState(() => _settings = updated);

      // If the server chose something other than what was asked for, say so rather than letting the
      // control silently snap back — a toggle that reverts with no explanation reads as a bug.
      final resulting = updated.byKey(setting.key);
      if (resulting != null && resulting.value != value) {
        showMessage(
          context,
          'Your account settings don\u2019t allow that, so this was set to '
          '${_valueLabel(resulting.value)} instead.',
        );
      }
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _saving.remove(setting.key));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final settings = _settings;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.settingsPrivacy)),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : settings == null
                  ? const EmptyStateView(
                      title: 'Unavailable',
                      message: 'Privacy settings could not be loaded.',
                    )
                  : RefreshIndicator(
                      onRefresh: _load,
                      child: ListView(
                        children: [
                          if (settings.minor)
                            const NoticeBanner(
                              message: 'Some settings are limited because this account is registered '
                                  'to someone under 18.',
                              icon: Icons.shield_outlined,
                              tone: NoticeTone.warning,
                            ),
                          for (final group in settings.grouped.entries)
                            SettingsSection(
                              title: _groupLabel(group.key),
                              children: [
                                for (final setting in group.value)
                                  _SettingRow(
                                    setting: setting,
                                    busy: _saving.contains(setting.key),
                                    onChanged: (value) => _change(setting, value),
                                  ),
                              ],
                            ),
                          const SizedBox(height: Space.x32),
                        ],
                      ),
                    ),
    );
  }

  static String _groupLabel(String group) => switch (group) {
        'profile' => 'Profile',
        'posts' => 'Posts',
        'graph' => 'Followers and friends',
        'messaging' => 'Messages',
        'tagging' => 'Tags and mentions',
        'discovery' => 'Discovery and search',
        'presence' => 'Activity status',
        'events' => 'Events',
        'comments' => 'Comments',
        _ => group.isEmpty
            ? 'General'
            : '${group[0].toUpperCase()}${group.substring(1)}',
      };

  static String _valueLabel(String value) => switch (value) {
        'EVERYONE' => 'Everyone',
        'FOLLOWERS' => 'Followers',
        'FRIENDS' => 'Friends',
        'CLOSE_FRIENDS' => 'Close friends',
        'NO_ONE' => 'No one',
        'ONLY_ME' => 'Only me',
        'YES' => 'On',
        'NO' => 'Off',
        _ => value,
      };
}

class _SettingRow extends StatelessWidget {
  const _SettingRow({required this.setting, required this.busy, required this.onChanged});

  final PrivacySetting setting;
  final bool busy;
  final void Function(String value) onChanged;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final label = _label(setting.key);
    final options = setting.options;

    if (busy) {
      return ListTile(
        title: Text(label),
        trailing: const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
      );
    }

    // A boolean renders as a switch, everything else as a picker. Driven by the server's `kind` rather
    // than by guessing from the current value, which would flip a control's type when a value changed.
    if (setting.kind == 'BOOLEAN') {
      return SwitchListTile(
        value: setting.value == 'YES',
        onChanged: (value) => onChanged(value ? 'YES' : 'NO'),
        title: Text(label, style: const TextStyle(fontSize: 14)),
        subtitle: setting.isDefault
            ? Text('Default', style: TextStyle(color: colors.textSubtle, fontSize: 11))
            : null,
      );
    }

    if (options.isEmpty) {
      // An unknown kind is shown read-only rather than rendered as a broken control. The server may add
      // a value domain before this app knows about it.
      return ListTile(
        title: Text(label, style: const TextStyle(fontSize: 14)),
        subtitle: Text(
          'Managed on the web app',
          style: TextStyle(color: colors.textSubtle, fontSize: 11),
        ),
        trailing: Text(
          PrivacySettingsScreenLabels.value(setting.value),
          style: TextStyle(color: colors.textMuted, fontSize: 13),
        ),
      );
    }

    return ListTile(
      title: Text(label, style: const TextStyle(fontSize: 14)),
      subtitle: setting.isDefault
          ? Text('Default', style: TextStyle(color: colors.textSubtle, fontSize: 11))
          : null,
      trailing: DropdownButton<String>(
        value: options.contains(setting.value) ? setting.value : null,
        hint: Text(PrivacySettingsScreenLabels.value(setting.value)),
        underline: const SizedBox.shrink(),
        isDense: true,
        style: TextStyle(fontSize: 13, color: colors.text),
        items: [
          for (final option in options)
            DropdownMenuItem(
              value: option,
              child: Text(PrivacySettingsScreenLabels.value(option)),
            ),
        ],
        onChanged: (value) {
          if (value != null) onChanged(value);
        },
      ),
    );
  }

  /// Human copy for a dotted setting key.
  ///
  /// Falls back to a de-dotted, sentence-cased version of the key. An unrecognised setting is therefore
  /// still usable rather than hidden — the server owns the catalogue, so this list will always lag it.
  static String _label(String key) => switch (key) {
        'privacy.profile.visibility' => 'Who can see your profile',
        'privacy.profile.searchability' => 'Who can find you in search',
        'privacy.profile.birthday_visibility' => 'Who can see your birthday',
        'privacy.profile.indexable' => 'Allow search engines to link to your profile',
        'privacy.posts.default_audience' => 'Default audience for new posts',
        'privacy.posts.max_audience' => 'Widest audience any post may have',
        'privacy.graph.who_can_follow' => 'Who can follow you',
        'privacy.graph.follow_approval' => 'Approve followers manually',
        'privacy.graph.who_can_friend' => 'Who can send friend requests',
        'privacy.graph.friends_visibility' => 'Who can see your friends',
        'privacy.graph.following_visibility' => 'Who can see who you follow',
        'privacy.messaging.who_can_message' => 'Who can message you',
        'privacy.messaging.read_receipts' => 'Send read receipts',
        'privacy.messaging.typing_indicators' => 'Show when you\u2019re typing',
        'privacy.tagging.who_can_tag' => 'Who can tag you',
        'privacy.tagging.who_can_mention' => 'Who can mention you',
        'privacy.tagging.tag_review' => 'Review tags before they appear',
        'privacy.comments.who_can_comment' => 'Who can comment on your posts',
        'privacy.discovery.find_by_email' => 'Let people find you by email',
        'privacy.discovery.find_by_phone' => 'Let people find you by phone number',
        'privacy.discovery.suggest_account' => 'Suggest your account to others',
        'privacy.presence.show_online_status' => 'Show when you\u2019re online',
        'privacy.presence.show_last_active' => 'Show when you were last active',
        'privacy.events.who_can_invite' => 'Who can invite you to events',
        _ => PrivacySettingsScreenLabels.fromKey(key),
      };
}

/// Label helpers, extracted so both the row and the screen share one fallback.
class PrivacySettingsScreenLabels {
  const PrivacySettingsScreenLabels._();

  static String value(String raw) => switch (raw) {
        'EVERYONE' => 'Everyone',
        'FOLLOWERS' => 'Followers',
        'FRIENDS' => 'Friends',
        'CLOSE_FRIENDS' => 'Close friends',
        'NO_ONE' => 'No one',
        'ONLY_ME' => 'Only me',
        'YES' => 'On',
        'NO' => 'Off',
        _ => raw,
      };

  static String fromKey(String key) {
    final last = key.split('.').last.replaceAll('_', ' ');
    if (last.isEmpty) return key;
    return '${last[0].toUpperCase()}${last.substring(1)}';
  }
}
