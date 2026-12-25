import 'dart:async';

import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';
import '../../widgets/step_up.dart';

/// Notification preferences, per category and per channel.
///
/// **A channel the deployment cannot deliver on is disabled and says why.**
/// Availability comes from the caller's current server receipt, never a local assumption.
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
  bool _previewUnconfirmed = false;
  String? _confirmedPreview;
  String? _previewStateOwner;
  late final Services _services;
  late final String? _owner;
  late int _scopeSession;
  late int _scopeEpoch;
  late StreamSubscription<void> _scopeChanges;
  int _generation = 0;
  bool _retired = false;
  bool _identityPending = false;
  bool _prefsConfirmed = false;

  String? _previewActor(Services services) {
    if (!services.api.hasSession || !services.session.isValidated ||
        services.session.status != AuthStatus.signedIn) {
      return null;
    }
    return services.session.profileCacheOwner;
  }

  bool get _ownsScope => !_retired && _owner != null &&
      _previewActor(_services) == _owner;

  bool get _canEdit => _ownsScope && _prefsConfirmed && !_saving && !_loading &&
      _scopeSession == _services.api.sessionGeneration &&
      _scopeEpoch == _services.api.credentialEpoch;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _previewActor(_services);
    _scopeSession = _services.api.sessionGeneration;
    _scopeEpoch = _services.api.credentialEpoch;
    _services.session.addListener(_scopeChanged);
    _scopeChanges = _services.api.credentialEpochChanges.listen((_) => _scopeChanged());
    if (_ownsScope) {
      _load();
    } else {
      _loading = false;
    }
  }

  @override
  void dispose() {
    _scopeChanges.cancel();
    _services.session.removeListener(_scopeChanged);
    super.dispose();
  }

  void _scopeChanged() {
    if (!mounted || _retired) return;
    final actor = _previewActor(_services);
    final session = _services.api.sessionGeneration;
    final epoch = _services.api.credentialEpoch;
    if (actor != null && actor != _owner) {
      ++_generation;
      _retired = true;
      setState(() {
        _preferences = null;
        _confirmedPreview = null;
        _previewStateOwner = null;
        _previewUnconfirmed = false;
        _prefsConfirmed = false;
        _loading = false;
        _saving = false;
        _error = null;
      });
      return;
    }
    if (session == _scopeSession && epoch == _scopeEpoch && _identityPending == (actor == null)) return;
    _scopeSession = session;
    _scopeEpoch = epoch;
    _identityPending = actor == null;
    ++_generation;
    setState(() {
      // An unresolved new identity sees no previous private settings. If
      // the same actor is revalidated, the old selection is historical
      // and disabled until an ordinary exact read confirms it again.
      _prefsConfirmed = false;
      _previewUnconfirmed = _preferences != null;
      _loading = false;
      _saving = false;
      _error = null;
    });
  }

  bool _current(int generation) => mounted && _ownsScope && generation == _generation &&
      _scopeSession == _services.api.sessionGeneration &&
      _scopeEpoch == _services.api.credentialEpoch;

  void _adopt(NotificationPreferences preferences) {
    _preferences = preferences;
    _confirmedPreview = preferences.previewMode;
    _previewStateOwner = _owner;
    _previewUnconfirmed = false;
    _prefsConfirmed = true;
  }

  Future<void> _load() async {
    if (!_ownsScope || _saving) return;
    final generation = ++_generation;
    setState(() {
      _loading = true;
      _error = null;
      _prefsConfirmed = false;
    });
    try {
      final preferences = await _services.account.notificationPreferencesForSettings();
      if (!_current(generation)) return;
      setState(() {
        _adopt(preferences);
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

  Future<void> _setPreviewMode(String? value) async {
    if (_previewUnconfirmed || value == null || value == _confirmedPreview || !_canEdit) return;
    await _confirmPreview(value);
  }

  Future<void> _confirmPreview(String? requestedMode) async {
    if (_saving || _loading || !_ownsScope || _previewStateOwner != _owner ||
        (requestedMode != null && !_canEdit)) {
      return;
    }
    final generation = ++_generation;
    setState(() => _saving = true);
    final observed = requestedMode == null
        ? await _services.account.checkNotificationPreviewMode()
        : await _services.account.setVerifiedNotificationPreviewMode(requestedMode);
    if (!_current(generation)) return;
    setState(() {
      _saving = false;
      if (observed == null) {
        _previewUnconfirmed = true;
        return;
      }
      // A preview-only receipt does not authorize a channel or delivery change.
      _confirmedPreview = observed;
      _previewUnconfirmed = false;
    });
  }

  bool _channelValue(NotificationCategoryPreference value, String channel) => switch (channel) {
    'inApp' => value.inApp,
    'push' => value.push,
    'email' => value.email,
    _ => false,
  };

  NotificationCategoryPreference? _category(NotificationPreferences preferences, String name) {
    for (final category in preferences.categories) {
      if (category.category == name) return category;
    }
    return null;
  }

  bool _channelAvailable(NotificationPreferences preferences, String channel) => switch (channel) {
    'inApp' => true,
    'push' => preferences.pushAvailable,
    'email' => preferences.emailAvailable,
    _ => false,
  };

  Future<void> _mutate(Future<NotificationPreferences> Function(int generation) action) async {
    if (!_canEdit) return;
    final generation = ++_generation;
    setState(() => _saving = true);
    try {
      final updated = await action(generation);
      if (!_current(generation)) return;
      setState(() {
        _adopt(updated);
        _saving = false;
      });
    } catch (error) {
      if (!mounted || !_current(generation)) return;
      setState(() {
        _saving = false;
        _prefsConfirmed = false;
      });
      showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _toggle(NotificationCategoryPreference category, String channel, bool value) async {
    final preferences = _preferences;
    if (!_canEdit || preferences == null ||
        !identical(_category(preferences, category.category), category) ||
        !_channelAvailable(preferences, channel) || _channelValue(category, channel) == value) {
      return;
    }
    await _mutate((generation) async {
      // Native PATCH replaces the category's enabled set. Re-read immediately
      // before changing only the intended channel, so sibling channels from
      // another-device update are not overwritten with a stale snapshot.
      final fresh = await _services.account.notificationPreferencesForSettings();
      if (!_current(generation)) throw StateError('Preferences scope retired.');
      final current = _category(fresh, category.category);
      if (current == null || !_channelAvailable(fresh, channel)) return fresh;
      if (_channelValue(current, channel) == value) return fresh;
      final updated = await _services.account.updateNotificationPreferences(categories: {
        current.category: {
          'inApp': channel == 'inApp' ? value : current.inApp,
          'push': channel == 'push' ? value : current.push,
          'email': channel == 'email' ? value : current.email,
        },
      });
      final observed = _category(updated, current.category);
      if (observed == null || _channelValue(observed, channel) != value) {
        throw const FormatException('Notification channel change unconfirmed.');
      }
      return updated;
    });
  }

  Future<void> _clearQuietHours() async {
    if (!_canEdit || _preferences?.hasQuietHours != true) return;
    await _mutate((_) async {
      final updated = await _services.account.updateNotificationPreferences(clearQuietHours: true);
      if (updated.hasQuietHours) throw const FormatException('Quiet hours change unconfirmed.');
      return updated;
    });
  }

  String _formatHour(BuildContext context, int hour) =>
      MaterialLocalizations.of(context).formatTimeOfDay(TimeOfDay(hour: hour, minute: 0),
          alwaysUse24HourFormat: true);

  Future<void> _editQuietHours() async {
    if (!_canEdit) return;
    final scope = SensitiveActionScope(_services);
    if (!scope.current) return;
    final words = L10n.of(context);
    var start = _preferences?.quietHoursStart ?? 22;
    var end = _preferences?.quietHoursEnd ?? 7;
    final selected = await showDialog<(int, int)>(
      context: context,
      builder: (context) => ScopedSensitiveContent(
        scope: scope,
        retired: AlertDialog(content: Text(words.stateErrorGeneric), actions: [
          TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(words.actionCancel)),
        ]),
        child: StatefulBuilder(builder: (context, change) {
          Widget hour(String label, int value, ValueChanged<int?> set) => Row(children: [
            Expanded(child: Text(label)),
            DropdownButton<int>(
              value: value,
              items: [
                for (var i = 0; i < 24; i++)
                  DropdownMenuItem(value: i, child: Text(_formatHour(context, i))),
              ],
              onChanged: set,
            ),
          ]);
          return AlertDialog(
            title: Text(words.settingsQuietHours),
            content: Column(mainAxisSize: MainAxisSize.min, children: [
              hour(words.notificationQuietStart, start, (value) {
                if (value != null) change(() => start = value);
              }),
              hour(words.notificationQuietEnd, end, (value) {
                if (value != null) change(() => end = value);
              }),
              if (start == end) Text(words.notificationQuietAllDay),
            ]),
            actions: [
              TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(words.actionCancel)),
              TextButton(onPressed: () {
                if (scope.current) Navigator.of(context).pop((start, end));
              }, child: Text(words.actionSave)),
            ],
          );
        }),
      ),
    );
    if (!mounted || !scope.current || !_canEdit || selected == null) return;
    if (_preferences?.quietHoursStart == selected.$1 && _preferences?.quietHoursEnd == selected.$2) return;
    await _mutate((_) async {
      final updated = await _services.account.updateNotificationPreferences(
          quietHoursStart: selected.$1, quietHoursEnd: selected.$2);
      if (updated.quietHoursStart != selected.$1 || updated.quietHoursEnd != selected.$2) {
        throw const FormatException('Quiet hours change unconfirmed.');
      }
      return updated;
    });
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final preferences = _ownsScope ? _preferences : null;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.settingsNotifications)),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : preferences == null
                  ? EmptyStateView(
                      title: l10n.privacyScreenUnavailableTitle,
                      message: l10n.notificationSettingsScreenUnavailableBody,
                      action: _ownsScope ? TextButton(onPressed: _load, child: Text(l10n.actionRetry)) : null,
                    )
                  : RefreshIndicator(
                      onRefresh:
                          _prefsConfirmed && _previewUnconfirmed ? () => _confirmPreview(null) : _load,
                      child: ListView(
                        children: [
                          if (!_prefsConfirmed)
                            NoticeBanner(message: l10n.notificationPreferencesRefreshRequired,
                              icon: Icons.refresh, onAction: _saving ? null : _load, actionLabel: l10n.actionRetry),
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
                            padding: const EdgeInsetsDirectional.fromSTEB(
                                Space.x16, Space.x16, Space.x16, Space.x4),
                            child: Row(
                              children: [
                                const Expanded(child: SizedBox.shrink()),
                                _ChannelHeader(label: l10n.notificationSettingsScreenChannelApp, enabled: true),
                                _ChannelHeader(
                                    label: l10n.notificationSettingsScreenChannelPush,
                                    enabled: preferences.pushAvailable),
                                _ChannelHeader(
                                    label: l10n.notificationSettingsScreenChannelEmail,
                                    enabled: preferences.emailAvailable),
                              ],
                            ),
                          ),
                          for (final category in preferences.categories)
                            _CategoryRow(
                              category: category,
                              pushAvailable: preferences.pushAvailable,
                              emailAvailable: preferences.emailAvailable,
                              enabled: _canEdit,
                              onToggle: (channel, value) => _toggle(category, channel, value),
                            ),
                          SettingsSection(
                            title: l10n.notificationSettingsScreenPreviews,
                            footnote: l10n.notificationSettingsScreenPreviewsFootnote,
                            children: [
                              Material(
                                type: MaterialType.transparency,
                                child: Column(
                                  children: [
                                    if (_previewUnconfirmed)
                                      ListTile(
                                        title: Semantics(
                                          liveRegion: true,
                                          child: Text(
                                            l10n.notificationPreviewUpdateUnconfirmed,
                                          ),
                                        ),
                                        trailing: TextButton(
                                          onPressed: _saving
                                              ? null
                                              : () => _confirmPreview(null),
                                          child: Text(
                                            l10n.notificationPreviewCheckCurrent,
                                          ),
                                        ),
                                      ),
                                    RadioGroup<String>(
                                      groupValue: _confirmedPreview,
                                      onChanged: _setPreviewMode,
                                      child: Column(
                                        children: [
                                          for (final mode in [
                                            (
                                              'FULL',
                                              l10n.notificationSettingsScreenPreviewFull,
                                            ),
                                            (
                                              'SENDER_ONLY',
                                              l10n.notificationSettingsScreenPreviewSender,
                                            ),
                                            (
                                              'GENERIC',
                                              l10n.notificationSettingsScreenPreviewGeneric,
                                            ),
                                          ])
                                            RadioListTile<String>(
                                              value: mode.$1,
                                              enabled:
                                                  _canEdit &&
                                                  !_previewUnconfirmed &&
                                                  _previewStateOwner != null,
                                              title: Text(
                                                mode.$2,
                                                style: const TextStyle(fontSize: 14),
                                              ),
                                            ),
                                        ],
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                          SettingsSection(
                            title: l10n.settingsQuietHours,
                            children: [
                              Material(type: MaterialType.transparency, child: ListTile(
                                leading: const Icon(Icons.bedtime_outlined),
                                title: Text(preferences.hasQuietHours
                                    ? (preferences.quietHoursStart == preferences.quietHoursEnd
                                        ? l10n.notificationQuietAllDay
                                        : '${_formatHour(context, preferences.quietHoursStart!)} – ${_formatHour(context, preferences.quietHoursEnd!)}')
                                    : l10n.privacyScreenValueOff,
                                    style: const TextStyle(fontSize: 14)),
                                subtitle: Text(l10n.notificationSettingsScreenQuietHoursBody,
                                  style: TextStyle(color: colors.textMuted, fontSize: 12)),
                                trailing: TextButton(onPressed: _canEdit ? _editQuietHours : null,
                                    child: Text(l10n.notificationQuietSet)),
                              )),
                              if (preferences.hasQuietHours)
                                Align(alignment: AlignmentDirectional.centerEnd, child: TextButton(
                                  onPressed: _canEdit ? _clearQuietHours : null,
                                  child: Text(l10n.notificationSettingsScreenTurnOff),
                                )),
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
    final l10n = L10n.of(context);
    final colors = context.colors;
    final label = notificationCategoryLabel(l10n, category.category);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: Space.x16, vertical: Space.x4),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      child: Row(
        children: [
          Expanded(
            child: Text(label, style: const TextStyle(fontSize: 14)),
          ),
          _Check(
            value: category.inApp,
            enabled: enabled,
            semanticLabel: l10n.notificationSettingsScreenInAppLabel(label),
            onChanged: (value) => onToggle('inApp', value),
          ),
          _Check(
            value: category.push,
            // Disabled rather than hidden, so the column stays aligned and the reason is discoverable
            // from the banner above rather than from an inexplicable gap.
            enabled: enabled && pushAvailable,
            semanticLabel: l10n.notificationSettingsScreenPushLabel(label),
            onChanged: (value) => onToggle('push', value),
          ),
          _Check(
            value: category.email,
            enabled: enabled && emailAvailable,
            semanticLabel: l10n.notificationSettingsScreenEmailLabel(label),
            onChanged: (value) => onToggle('email', value),
          ),
        ],
      ),
    );
  }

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

/// A notification category in the reader's language. Shared with onboarding's notifications step.
String notificationCategoryLabel(L10n l10n, String category) => switch (category) {
        'FOLLOW' => l10n.notificationSettingsScreenCatFollow,
        'FRIEND_REQUEST' => l10n.requestsFriends,
        'FRIEND_ACCEPTED' => l10n.notificationSettingsScreenCatFriendAccepted,
        'REACTION' => l10n.notificationSettingsScreenCatReaction,
        'COMMENT' => l10n.postCommentsTitle,
        'REPLY' => l10n.notificationSettingsScreenCatReply,
        'MENTION' => l10n.notificationSettingsScreenCatMention,
        'TAG' => l10n.notificationSettingsScreenCatTag,
        'REPOST' => l10n.notificationSettingsScreenCatRepost,
        'MESSAGE' => l10n.navMessages,
        'GROUP_INVITE' => l10n.notificationSettingsScreenCatCommunityInvite,
        'COMMUNITY_INVITE' => l10n.notificationSettingsScreenCatCommunityInvite,
        'EVENT_REMINDER' => l10n.notificationSettingsScreenCatEventReminder,
        'EVENT_INVITE' => l10n.notificationSettingsScreenCatEventInvite,
        'EVENT_DISCUSSION' => l10n.notificationSettingsScreenCatEventDiscussion,
        'COMMUNITY_POST_REMOVED' => l10n.notificationSettingsScreenCatCommunityPostRemoved,
        'PAGE_ACTIVITY' => l10n.notificationSettingsScreenCatPageActivity,
        'CREATOR_UPDATE' => l10n.notificationSettingsScreenCatCreatorUpdate,
        'SECURITY_ALERT' => l10n.notificationSettingsScreenCatSecurityAlert,
        'MODERATION' => l10n.notificationSettingsScreenCatModeration,
        _ => category
            .split('_')
            .map((word) => word.isEmpty
                ? word
                : '${word[0]}${word.substring(1).toLowerCase()}')
            .join(' '),
      };
