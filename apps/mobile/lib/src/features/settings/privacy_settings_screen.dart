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
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    setState(() => _saving.add(setting.key));
    try {
      final updated = await services.account.updatePrivacy({setting.key: value});
      // Applied before anything else: a withdrawal of analytics consent must stop collection now, not at the
      // next launch.
      services.analytics.applyPrivacySettings(updated);
      if (!mounted) return;
      setState(() => _settings = updated);

      // If the server chose something other than what was asked for, say so rather than letting the
      // control silently snap back — a toggle that reverts with no explanation reads as a bug.
      final resulting = updated.byKey(setting.key);
      if (resulting != null && resulting.value != value) {
        showMessage(
          context,
          l10n.privacyScreenFloored(PrivacySettingsScreenLabels.value(l10n, resulting.value)),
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
                  ? EmptyStateView(
                      title: l10n.privacyScreenUnavailableTitle,
                      message: l10n.privacyScreenUnavailableBody,
                    )
                  : RefreshIndicator(
                      onRefresh: _load,
                      child: ListView(
                        children: [
                          if (settings.minor)
                            NoticeBanner(
                              message: l10n.privacyScreenMinorNotice,
                              icon: Icons.shield_outlined,
                              tone: NoticeTone.warning,
                            ),
                          for (final group in settings.grouped.entries)
                            SettingsSection(
                              title: _groupLabel(l10n, group.key),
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

  static String _groupLabel(L10n l10n, String group) => switch (group) {
        'profile' => l10n.navProfile,
        'posts' => l10n.profilePosts,
        'graph' => l10n.privacyScreenGroupGraph,
        'messaging' => l10n.navMessages,
        'tagging' => l10n.privacyScreenGroupTagging,
        'discovery' => l10n.privacyScreenGroupDiscovery,
        'presence' => l10n.privacyScreenGroupPresence,
        'events' => l10n.eventsTitle,
        'comments' => l10n.postCommentsTitle,
        _ => group.isEmpty
            ? l10n.privacyScreenGroupGeneral
            : '${group[0].toUpperCase()}${group.substring(1)}',
      };

}

class _SettingRow extends StatelessWidget {
  const _SettingRow({required this.setting, required this.busy, required this.onChanged});

  final PrivacySetting setting;
  final bool busy;
  final void Function(String value) onChanged;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final label = _label(l10n, setting.key);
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
            ? Text(l10n.privacyScreenDefault, style: TextStyle(color: colors.textSubtle, fontSize: 11))
            : null,
      );
    }

    if (options.isEmpty) {
      // An unknown kind is shown read-only rather than rendered as a broken control. The server may add
      // a value domain before this app knows about it.
      return ListTile(
        title: Text(label, style: const TextStyle(fontSize: 14)),
        subtitle: Text(
          l10n.privacyScreenManagedOnWeb,
          style: TextStyle(color: colors.textSubtle, fontSize: 11),
        ),
        trailing: Text(
          PrivacySettingsScreenLabels.value(l10n, setting.value),
          style: TextStyle(color: colors.textMuted, fontSize: 13),
        ),
      );
    }

    return ListTile(
      title: Text(label, style: const TextStyle(fontSize: 14)),
      subtitle: setting.isDefault
          ? Text(l10n.privacyScreenDefault, style: TextStyle(color: colors.textSubtle, fontSize: 11))
          : null,
      trailing: DropdownButton<String>(
        value: options.contains(setting.value) ? setting.value : null,
        hint: Text(PrivacySettingsScreenLabels.value(l10n, setting.value)),
        underline: const SizedBox.shrink(),
        isDense: true,
        style: TextStyle(fontSize: 13, color: colors.text),
        items: [
          for (final option in options)
            DropdownMenuItem(
              value: option,
              child: Text(PrivacySettingsScreenLabels.value(l10n, option)),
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
  static String _label(L10n l10n, String key) => switch (key) {
        'privacy.profile.visibility' => l10n.privacyScreenProfileVisibility,
        'privacy.profile.searchability' => l10n.privacyScreenProfileSearchability,
        'privacy.profile.birthday_visibility' => l10n.privacyScreenBirthdayVisibility,
        'privacy.profile.indexable' => l10n.privacyScreenIndexable,
        'privacy.posts.default_audience' => l10n.privacyScreenDefaultAudience,
        'privacy.posts.max_audience' => l10n.privacyScreenMaxAudience,
        'privacy.graph.who_can_follow' => l10n.privacyScreenWhoCanFollow,
        'privacy.graph.follow_approval' => l10n.privacyScreenFollowApproval,
        'privacy.graph.who_can_friend' => l10n.privacyScreenWhoCanFriend,
        'privacy.graph.friends_visibility' => l10n.privacyScreenFriendsVisibility,
        'privacy.graph.following_visibility' => l10n.privacyScreenFollowingVisibility,
        'privacy.messaging.who_can_message' => l10n.privacyScreenWhoCanMessage,
        'privacy.messaging.read_receipts' => l10n.privacyScreenReadReceipts,
        'privacy.messaging.typing_indicators' => l10n.privacyScreenTypingIndicators,
        'privacy.tagging.who_can_tag' => l10n.privacyScreenWhoCanTag,
        'privacy.tagging.who_can_mention' => l10n.privacyScreenWhoCanMention,
        'privacy.tagging.tag_review' => l10n.privacyScreenTagReview,
        'privacy.comments.who_can_comment' => l10n.privacyScreenWhoCanComment,
        'privacy.discovery.find_by_email' => l10n.privacyScreenFindByEmail,
        'privacy.discovery.find_by_phone' => l10n.privacyScreenFindByPhone,
        'privacy.discovery.suggest_account' => l10n.privacyScreenSuggestAccount,
        'privacy.presence.show_online_status' => l10n.privacyScreenShowOnline,
        'privacy.presence.show_last_active' => l10n.privacyScreenShowLastActive,
        'privacy.events.who_can_invite' => l10n.privacyScreenWhoCanInvite,
        _ => PrivacySettingsScreenLabels.fromKey(key),
      };
}

/// Label helpers, extracted so both the row and the screen share one fallback.
class PrivacySettingsScreenLabels {
  const PrivacySettingsScreenLabels._();

  static String value(L10n l10n, String raw) => switch (raw) {
        'EVERYONE' => l10n.privacyScreenValueEveryone,
        'FOLLOWERS' => l10n.profileFollowers,
        'FRIENDS' => l10n.profileFriends,
        'CLOSE_FRIENDS' => l10n.privacyScreenValueCloseFriends,
        'NO_ONE' => l10n.privacyScreenValueNoOne,
        'ONLY_ME' => l10n.privacyScreenValueOnlyMe,
        'YES' => l10n.privacyScreenValueOn,
        'NO' => l10n.privacyScreenValueOff,
        _ => raw,
      };

  static String fromKey(String key) {
    final last = key.split('.').last.replaceAll('_', ' ');
    if (last.isEmpty) return key;
    return '${last[0].toUpperCase()}${last.substring(1)}';
  }
}
