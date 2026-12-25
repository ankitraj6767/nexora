import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/l10n_format.dart';
import '../../widgets/states.dart';

/// Privacy settings, rendered from the **server's** catalogue.
///
/// Keys, values and defaults come from `GET /privacy/settings`; each setting is drawn by its `kind`, exactly
/// as the web's `PrivacyForm` does:
///
///  - `BOOLEAN` — a switch (`true` / `false` on the wire).
///  - `LEVEL` — a picker over `PrivacyLevel`, most open to most closed (`EVERYONE` … `NO_ONE`).
///  - `AUDIENCE` — a picker over `Audience` without `CUSTOM`, which is meaningless as a default.
///
/// A setting's allowed values are the server's own list when it sends one (`allowedValues`), and the kind's
/// domain otherwise — which is what the server accepts today for every setting. An unrecognised kind is shown
/// read-only rather than as a control that would send values the server rejects.
///
/// **Only the changed key is sent.** Every key in a `PATCH /privacy/settings` becomes permanently explicit
/// server-side and stops following product defaults, so each change is one PATCH carrying one key — never the
/// whole form.
///
/// **Minor locks.** A 13–17 account cannot change the settings in [PrivacySetting.minorLockedKeys] (the server
/// answers `MINOR_LOCKED`); they are shown with the reason instead of a control.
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
  bool _loading = false;
  String? _savingKey;
  late final Services _services;
  late final String? _owner;
  late int _session;
  late int _epoch;
  StreamSubscription<void>? _scopeChanges;
  bool _retired = false;
  bool _identityPending = false;
  bool _confirmed = false;
  int _generation = 0;

  String? get _actor => _services.session.status == AuthStatus.signedIn &&
      _services.session.isValidated ? _services.session.profileCacheOwner : null;

  bool get _ownsScope => !_retired && _owner != null && _owner == _actor;
  bool _current(int generation) => mounted && _ownsScope && generation == _generation &&
      _session == _services.api.sessionGeneration && _epoch == _services.api.credentialEpoch;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _actor;
    _session = _services.api.sessionGeneration;
    _epoch = _services.api.credentialEpoch;
    _services.session.addListener(_scopeChanged);
    _scopeChanges = _services.api.credentialEpochChanges.listen((_) => _scopeChanged());
    _load();
  }

  @override
  void dispose() {
    _scopeChanges?.cancel();
    _services.session.removeListener(_scopeChanged);
    super.dispose();
  }

  void _scopeChanged() {
    if (!mounted || _retired) return;
    final actor = _actor;
    final session = _services.api.sessionGeneration;
    final epoch = _services.api.credentialEpoch;
    if (actor != null && actor != _owner) {
      _retired = true;
      ++_generation;
      setState(() {
        _settings = null;
        _confirmed = false;
        _loading = false;
        _savingKey = null;
        _error = null;
      });
      return;
    }
    if (_session == session && _epoch == epoch && _identityPending == (actor == null)) return;
    _session = session;
    _epoch = epoch;
    _identityPending = actor == null;
    ++_generation;
    setState(() {
      _confirmed = false;
      _loading = false;
      _savingKey = null;
      _error = null;
    });
  }

  Future<void> _load() async {
    if (!_ownsScope || _loading || _savingKey != null) return;
    final generation = ++_generation;
    setState(() {
      _loading = true;
      _error = null;
      _confirmed = false;
    });
    try {
      final settings = await _services.account.privacySettings();
      if (!_current(generation)) return;
      _applyOwnConsent(settings);
      setState(() {
        _settings = settings;
        _confirmed = true;
        _loading = false;
      });
    } catch (error) {
      if (!_current(generation)) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  void _applyOwnConsent(PrivacySettings settings) {
    final consent = settings.byKey('privacy.data.analytics_telemetry');
    if (_ownsScope && consent != null && consent.canEdit) {
      _services.analytics.applyPrivacySettings(settings);
    }
  }

  Future<void> _change(PrivacySetting setting, String value) async {
    final settings = _settings;
    if (!_ownsScope || !_confirmed || _loading || _savingKey != null ||
        settings == null || !identical(settings.byKey(setting.key), setting) ||
        !setting.canEdit || setting.lockedFor(minor: settings.minor) ||
        !setting.options.contains(value) || value == setting.value) {
      return;
    }

    final l10n = L10n.of(context);
    final generation = ++_generation;
    setState(() => _savingKey = setting.key);
    try {
      final updated = await _services.account.updatePrivacy({setting.key: value});
      if (!mounted || !_current(generation)) return;
      // A catalogue from another actor/credential never changes this
      // session's consent. An omitted or unknown consent is not a grant.
      _applyOwnConsent(updated);
      setState(() => _settings = updated);
      final resulting = updated.byKey(setting.key);
      if (resulting != null && resulting.value != value) {
        showMessage(context, l10n.privacyScreenFloored(
            PrivacySettingsScreenLabels.value(l10n, resulting)));
      }
    } catch (error) {
      if (!mounted || !_current(generation)) return;
      if (error is! ApiException || error.status < 400 || error.status >= 500 || error.isNetwork ||
          const [401, 403, 408, 409].contains(error.status)) {
        setState(() => _confirmed = false);
      }
      final minorLocked = error is ApiException && error.fieldCode(setting.key) == 'MINOR_LOCKED';
      showMessage(context, minorLocked ? l10n.privacyScreenMinorLocked : describeError(error), isError: true);
    } finally {
      if (_current(generation)) setState(() => _savingKey = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final settings = _ownsScope ? _settings : null;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.settingsPrivacy)),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : settings == null || settings.settings.isEmpty
                  ? EmptyStateView(
                      title: l10n.privacyScreenUnavailableTitle,
                      message: l10n.privacyScreenUnavailableBody,
                      action: _ownsScope ? TextButton(onPressed: _load, child: Text(l10n.actionRetry)) : null,
                    )
                  : RefreshIndicator(
                      onRefresh: _load,
                      child: ListView(
                        children: [
                          if (!_confirmed)
                            NoticeBanner(message: l10n.privacySettingsRefreshRequired,
                              icon: Icons.refresh, onAction: _load, actionLabel: l10n.actionRetry),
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
                                  // Its own transparent Material, so the row's ink shows above the section's
                                  // painted background rather than under it.
                                  Material(
                                    type: MaterialType.transparency,
                                    child: PrivacySettingRow(
                                      key: ValueKey('privacy-${setting.key}'),
                                      setting: setting,
                                      locked: setting.lockedFor(minor: settings.minor),
                                      busy: _savingKey == setting.key,
                                      onChanged: _confirmed && _savingKey == null
                                          ? (value) => _change(setting, value)
                                          : null,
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

  static String _groupLabel(L10n l10n, String group) => switch (group) {
        'profile' => l10n.navProfile,
        'graph' => l10n.privacyScreenGroupGraph,
        'content' => l10n.privacyScreenGroupContent,
        'messaging' => l10n.navMessages,
        'events' => l10n.eventsTitle,
        'presence' => l10n.privacyScreenGroupPresence,
        'discovery' => l10n.privacyScreenGroupDiscovery,
        'data' => l10n.privacyScreenGroupData,
        'general' => l10n.privacyScreenGroupGeneral,
        _ => group.isEmpty
            ? l10n.privacyScreenGroupGeneral
            : '${group[0].toUpperCase()}${group.substring(1).replaceAll('_', ' ')}',
      };
}

/// One setting: a switch, a picker, or — when locked for this account or of a kind this app does not know —
/// its current value with the reason.
class PrivacySettingRow extends StatelessWidget {
  const PrivacySettingRow({
    super.key,
    required this.setting,
    required this.busy,
    required this.onChanged,
    this.locked = false,
  });

  final PrivacySetting setting;
  final bool busy;

  /// Forced for this account (a minor's [PrivacySetting.minorLockedKeys]); shown with the reason, not editable.
  final bool locked;
  final void Function(String value)? onChanged;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final label = PrivacySettingsScreenLabels.setting(l10n, setting.key);
    final options = setting.options;
    final change = onChanged;
    final current = PrivacySettingsScreenLabels.value(l10n, setting);
    final defaultNote = setting.isDefault
        ? Text(l10n.privacyScreenDefault, style: TextStyle(color: colors.textSubtle, fontSize: 11))
        : null;

    if (busy) {
      return ListTile(
        title: Text(label, style: const TextStyle(fontSize: 14)),
        trailing: SizedBox(
          width: 18,
          height: 18,
          child: CircularProgressIndicator(strokeWidth: 2, semanticsLabel: l10n.privacyScreenSaving),
        ),
      );
    }

    if (locked || !setting.canEdit || options.isEmpty) {
      // Read-only: the value, and — when it is a rule rather than an unknown kind — why it cannot change.
      return MergeSemantics(
        child: ListTile(
          title: Text(label, style: const TextStyle(fontSize: 14)),
          subtitle: locked
              ? Text(l10n.privacyScreenMinorLocked, style: TextStyle(color: colors.textSubtle, fontSize: 11))
              : null,
          trailing: Text(current, style: TextStyle(color: colors.textMuted, fontSize: 13)),
        ),
      );
    }

    // Driven by the server's `kind` rather than guessed from the current value, which would flip a control's
    // type when a value changed.
    if (setting.isBoolean) {
      return SwitchListTile(
        value: setting.isOn,
        onChanged: change == null ? null : (value) => change(value ? 'true' : 'false'),
        title: Text(label, style: const TextStyle(fontSize: 14)),
        subtitle: defaultNote,
      );
    }

    // A value the server holds but this list does not (a server newer than the app) is kept as its own entry
    // rather than silently replaced: otherwise the picker would show the first option and a tap elsewhere
    // would read as though the setting were already that.
    final entries = [
      if (!options.contains(setting.value) && setting.value.isNotEmpty) setting.value,
      ...options,
    ];

    return ListTile(
      title: Text(label, style: const TextStyle(fontSize: 14)),
      subtitle: defaultNote,
      trailing: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 48),
        child: DropdownButton<String>(
          key: ValueKey('privacy-picker-${setting.key}'),
          value: setting.value.isEmpty ? null : setting.value,
          hint: Text(current),
          underline: const SizedBox.shrink(),
          style: TextStyle(fontSize: 13, color: colors.text),
          items: [
            for (final option in entries)
              DropdownMenuItem(
                value: option,
                enabled: options.contains(option),
                child: Text(PrivacySettingsScreenLabels.optionLabel(l10n, setting.kind, option)),
              ),
          ],
          onChanged: change == null
              ? null
              : (value) {
                  if (value != null) change(value);
                },
        ),
      ),
    );
  }
}

/// Label helpers, shared by the row and the screen.
class PrivacySettingsScreenLabels {
  const PrivacySettingsScreenLabels._();

  /// The current value of [setting], in words.
  static String value(L10n l10n, PrivacySetting setting) => optionLabel(l10n, setting.kind, setting.value);

  /// One value of a setting of [kind], in words. Unknown values are shown as sent rather than hidden.
  static String optionLabel(L10n l10n, String kind, String raw) {
    if (kind == 'AUDIENCE') return audienceLabelOf(l10n, raw);
    if (kind == 'BOOLEAN') {
      if (raw == 'true') return l10n.privacyScreenValueOn;
      if (raw == 'false') return l10n.privacyScreenValueOff;
      return raw;
    }
    return level(l10n, raw);
  }

  /// A `PrivacyLevel`, in words — every one of the six has copy in every locale.
  static String level(L10n l10n, String raw) => switch (raw) {
        'EVERYONE' => l10n.privacyScreenValueEveryone,
        'FOLLOWERS' => l10n.privacyScreenValueFollowers,
        'FRIENDS_OF_FRIENDS' => l10n.privacyScreenValueFriendsOfFriends,
        'FRIENDS' => l10n.privacyScreenValueFriends,
        'CLOSE_FRIENDS' => l10n.privacyScreenValueCloseFriends,
        'NO_ONE' => l10n.privacyScreenValueNoOne,
        _ => raw,
      };

  /// Human copy for a server setting key (`PrivacySetting`'s catalogue, the same keys the web's form labels).
  ///
  /// Falls back to a de-dotted label for a future read-only setting; never
  /// invents an editable control for a key this app does not understand.
  static String setting(L10n l10n, String key) => switch (key) {
        'privacy.profile.visibility' => l10n.privacyScreenProfileVisibility,
        'privacy.profile.searchability' => l10n.privacyScreenProfileSearchability,
        'privacy.profile.suggest_to_others' => l10n.privacyScreenSuggestAccount,
        'privacy.profile.bio_visibility' => l10n.privacyScreenBioVisibility,
        'privacy.profile.location_visibility' => l10n.privacyScreenLocationVisibility,
        'privacy.profile.work_education_visibility' => l10n.privacyScreenWorkEducationVisibility,
        'privacy.profile.communities_visibility' => l10n.privacyScreenCommunitiesVisibility,
        'privacy.profile.birthday_visibility' => l10n.privacyScreenBirthdayVisibility,
        'privacy.graph.friends_list_visibility' => l10n.privacyScreenFriendsVisibility,
        'privacy.graph.following_list_visibility' => l10n.privacyScreenFollowingVisibility,
        'privacy.graph.followers_list_visibility' => l10n.privacyScreenFollowersVisibility,
        'privacy.graph.follow_approval_required' => l10n.privacyScreenFollowApproval,
        'privacy.graph.who_can_send_friend_request' => l10n.privacyScreenWhoCanFriend,
        'privacy.content.default_post_audience' => l10n.privacyScreenDefaultAudience,
        'privacy.content.post_visibility_ceiling' => l10n.privacyScreenMaxAudience,
        'privacy.content.who_can_comment' => l10n.privacyScreenWhoCanComment,
        'privacy.content.who_can_share' => l10n.privacyScreenWhoCanShare,
        'privacy.content.who_can_tag' => l10n.privacyScreenWhoCanTag,
        'privacy.content.tag_review_required' => l10n.privacyScreenTagReview,
        'privacy.content.who_can_mention' => l10n.privacyScreenWhoCanMention,
        'privacy.messaging.who_can_message' => l10n.privacyScreenWhoCanMessage,
        'privacy.messaging.who_can_add_to_group' => l10n.privacyScreenWhoCanAddToGroup,
        'privacy.messaging.read_receipts' => l10n.privacyScreenReadReceipts,
        'privacy.messaging.typing_indicators' => l10n.privacyScreenTypingIndicators,
        'privacy.events.who_can_invite' => l10n.privacyScreenWhoCanInvite,
        'privacy.presence.show_online_status' => l10n.privacyScreenShowOnline,
        'privacy.presence.show_last_active' => l10n.privacyScreenShowLastActive,
        'privacy.search_engine_indexing' => l10n.privacyScreenIndexable,
        'privacy.discovery.by_email' => l10n.privacyScreenFindByEmail,
        'privacy.discovery.by_phone' => l10n.privacyScreenFindByPhone,
        'privacy.discovery.contact_sync' => l10n.privacyScreenContactSync,
        'privacy.data.personalised_recommendations' => l10n.privacyScreenPersonalisedRecommendations,
        'privacy.data.analytics_telemetry' => l10n.privacyScreenAnalyticsTelemetry,
        'privacy.data.sensitive_content_filter' => l10n.privacyScreenSensitiveContentFilter,
        _ => fromKey(key),
      };

  static String fromKey(String key) {
    final last = key.split('.').last.replaceAll('_', ' ');
    if (last.isEmpty) return key;
    return '${last[0].toUpperCase()}${last.substring(1)}';
  }
}
