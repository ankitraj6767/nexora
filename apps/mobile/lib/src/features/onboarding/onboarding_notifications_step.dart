import 'dart:async';

import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/brand.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';
import '../settings/notification_settings_screen.dart';

/// Only a genuine current active onboarding action may write notification
/// preferences or ask the OS. A build without push stays in-app only.
class OnboardingNotificationsStep extends StatefulWidget {
  const OnboardingNotificationsStep({
    super.key,
    required this.active,
    required this.scopeCurrent,
    required this.pushConfigured,
    required this.onNext,
    required this.onSkip,
    required this.onAttempting,
  });
  final bool active, pushConfigured;
  final bool Function() scopeCurrent;
  final VoidCallback onNext, onSkip;
  final ValueChanged<bool> onAttempting;

  @override
  State<OnboardingNotificationsStep> createState() =>
      _OnboardingNotificationsStepState();
}

const _categories = ['MESSAGE', 'REPLY', 'MENTION', 'FOLLOW'];

class _OnboardingNotificationsStepState
    extends State<OnboardingNotificationsStep> {
  NotificationPreferences? _preferences;
  final _choices = <String, bool>{};
  bool _loading = false,
      _working = false,
      _attempting = false,
      _retired = false;
  Object? _error;
  String? _review;
  late final Services _services;
  late final String? _owner;
  late final int _session;
  late int _epoch;
  int _generation = 0;
  StreamSubscription<void>? _credentials;

  String? get _actor =>
      _services.api.hasSession &&
          _services.session.isValidated &&
          _services.session.status == AuthStatus.signedIn
      ? _services.session.profileCacheOwner
      : null;
  bool get _owns =>
      mounted &&
      !_retired &&
      _owner != null &&
      _actor == _owner &&
      _session == _services.api.sessionGeneration &&
      _epoch == _services.api.credentialEpoch;
  bool get _active => _owns && widget.active && widget.scopeCurrent();
  bool _current(int generation) => _active && _generation == generation;
  bool get _editable =>
      _active &&
      !_loading &&
      !_working &&
      _error == null &&
      _review == null &&
      _preferences != null;
  bool get _pushPossible =>
      widget.pushConfigured && _preferences?.pushAvailable == true;
  bool get _canPrompt =>
      _pushPossible && _choices.values.any((enabled) => enabled);
  bool get _canSubmit => _editable && _choices.isNotEmpty;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _actor;
    _session = _services.api.sessionGeneration;
    _epoch = _services.api.credentialEpoch;
    _services.session.addListener(_sync);
    _credentials = _services.api.credentialEpochChanges.listen((_) => _sync());
    if (_active) _load();
  }

  @override
  void didUpdateWidget(OnboardingNotificationsStep oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.active && !widget.active) {
      _reset();
    } else if (!oldWidget.active && widget.active && _active) {
      _load();
    }
  }

  void _reset() {
    final pending = _attempting && _working;
    _generation++;
    _preferences = null;
    _choices.clear();
    _loading = _working = _attempting = false;
    _error = _review = null;
    if (pending) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && !(_attempting && _working)) widget.onAttempting(false);
      });
    }
  }

  void _sync() {
    if (!mounted || _retired) return;
    if (_actor != _owner || _session != _services.api.sessionGeneration) {
      setState(() {
        _retired = true;
        _reset();
      });
      return;
    }
    final epoch = _services.api.credentialEpoch;
    if (epoch != _epoch) {
      _epoch = epoch;
      setState(_reset);
      if (_active) _load();
    }
  }

  @override
  void dispose() {
    _services.session.removeListener(_sync);
    _credentials?.cancel();
    super.dispose();
  }

  Map<String, NotificationCategoryPreference> _curated(
    NotificationPreferences prefs,
  ) => {
    for (final category in prefs.categories)
      if (_categories.contains(category.category)) category.category: category,
  };
  void _adopt(NotificationPreferences prefs) {
    _preferences = prefs;
    final push = widget.pushConfigured && prefs.pushAvailable;
    _choices
      ..clear()
      ..addAll({
        for (final entry in _curated(prefs).entries)
          entry.key: entry.value.inApp || (push && entry.value.push),
      });
  }

  Future<void> _load() async {
    if (!_active || _working) return;
    setState(() {
      _reset();
      _loading = true;
    });
    final generation = _generation;
    try {
      final prefs = await _services.account
          .notificationPreferencesForSettings();
      if (!_current(generation)) return;
      setState(() {
        _adopt(prefs);
        _loading = false;
      });
    } catch (error) {
      if (!_current(generation)) return;
      setState(() {
        _loading = false;
        _error = error;
      });
    }
  }

  bool _sameBaseline(NotificationPreferences a, NotificationPreferences b) {
    if (a.pushAvailable != b.pushAvailable) return false;
    final old = _curated(a), fresh = _curated(b);
    return old.length == fresh.length &&
        old.entries.every((entry) {
          final next = fresh[entry.key], prior = entry.value;
          return next != null &&
              next.inApp == prior.inApp &&
              next.push == prior.push &&
              next.email == prior.email;
        });
  }

  Future<void> _turnOn() async {
    final baseline = _preferences;
    if (!_canSubmit || baseline == null) return;
    final choices = Map<String, bool>.unmodifiable(_choices),
        generation = ++_generation,
        l = L10n.of(context);
    setState(() {
      _working = true;
      _attempting = false;
    });
    try {
      final fresh = await _services.account
          .notificationPreferencesForSettings();
      if (!_current(generation)) return;
      if (!_sameBaseline(baseline, fresh)) {
        setState(() {
          _adopt(fresh);
          _review = l.onboardingNotificationsReviewChanged;
        });
        return;
      }
      final push = widget.pushConfigured && fresh.pushAvailable;
      final changes = {
        for (final entry in _curated(fresh).entries)
          entry.key: {
            'inApp': choices[entry.key]!,
            'push': push ? choices[entry.key]! : entry.value.push,
            'email': entry.value.email,
          },
      };
      if (changes.isEmpty) return;
      _attempting = true;
      widget.onAttempting(true);
      final receipt = await _services.account.updateNotificationPreferences(
        categories: changes,
      );
      if (!_current(generation)) return;
      final actual = _curated(receipt);
      for (final entry in changes.entries) {
        final category = actual[entry.key];
        if (category == null ||
            category.inApp != entry.value['inApp'] ||
            category.push != entry.value['push'] ||
            category.email != entry.value['email']) {
          throw const FormatException('Notification preferences unconfirmed');
        }
      }
      setState(() => _adopt(receipt));
      // Account choices are already confirmed. The separate device operation
      // is explicit, only when selected push channels are actually available.
      final prompt =
          push &&
          receipt.pushAvailable &&
          changes.values.any((row) => row['push'] == true);
      if (prompt && _current(generation)) {
        final registered = await _services.push.register(prompt: true);
        if (!_current(generation)) return;
        if (mounted) {
          showMessage(
            context,
            registered
                ? l.onboardingNotificationsOn
                : l.onboardingNotificationsDeclined,
          );
        }
      }
      if (!_current(generation)) return;
      widget.onAttempting(false);
      setState(() => _working = false);
      if (_current(generation)) widget.onNext();
    } catch (_) {
      if (!_current(generation)) return;
      setState(
        () => _review = _attempting
            ? l.onboardingNotificationsReviewUnknown
            : l.onboardingNotificationsReviewChanged,
      );
    } finally {
      if (_current(generation)) {
        if (_attempting) widget.onAttempting(false);
        setState(() => _working = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!widget.active) return const SizedBox.shrink();
    final l = L10n.of(context),
        colors = context.colors,
        generation = _generation;
    return Padding(
      padding: const EdgeInsets.all(Space.x24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: Space.x16),
          Text(
            l.onboardingNotificationsTitle,
            style: Theme.of(context).textTheme.titleLarge,
          ),
          const SizedBox(height: Space.x8),
          Text(
            _preferences != null && !_pushPossible
                ? l.onboardingNotificationsInAppOnly
                : l.onboardingNotificationsBody,
            style: TextStyle(color: colors.textMuted, height: 1.45),
          ),
          const SizedBox(height: Space.x16),
          Expanded(
            child: !_owns
                ? EmptyStateView(
                    title: l.editProfileScopeUnavailable,
                    message: l.editProfileScopeUnavailableBody,
                  )
                : _loading
                ? const LoadingState()
                : _review != null
                ? EmptyStateView(
                    title: l.stateErrorTitle,
                    message: _review!,
                    action: OutlinedButton(
                      onPressed: _working ? null : _load,
                      child: Text(l.onboardingNotificationsReviewCurrent),
                    ),
                  )
                : _error != null
                ? ErrorStateView(error: _error!, onRetry: _load)
                : _choices.isEmpty
                ? EmptyStateView(
                    title: l.onboardingNotificationsUnavailable,
                    message: l.onboardingNotificationsChooseLater,
                  )
                : ListView(
                    children: [
                      for (final entry in _choices.entries)
                        SwitchListTile(
                          key: ValueKey('onboarding-notification-${entry.key}'),
                          value: entry.value,
                          contentPadding: EdgeInsets.zero,
                          title: Text(notificationCategoryLabel(l, entry.key)),
                          onChanged: _editable
                              ? (value) {
                                  if (_current(generation) && _editable) {
                                    setState(() => _choices[entry.key] = value);
                                  }
                                }
                              : null,
                        ),
                      if (_canPrompt)
                        Padding(
                          padding: const EdgeInsetsDirectional.only(
                            top: Space.x12,
                          ),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Icon(
                                Icons.info_outline,
                                size: 16,
                                color: colors.textSubtle,
                              ),
                              const SizedBox(width: Space.x8),
                              Expanded(
                                child: Text(
                                  l.onboardingNotificationsPromptNext(
                                    Brand.name,
                                  ),
                                  style: TextStyle(
                                    color: colors.textSubtle,
                                    fontSize: 12,
                                    height: 1.4,
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ),
                    ],
                  ),
          ),
          FilledButton(
            key: const Key('onboarding-notifications-next'),
            onPressed: _canSubmit ? _turnOn : null,
            child: _working
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: Colors.white,
                    ),
                  )
                : Text(
                    _canPrompt ? l.onboardingNotificationsTurnOn : l.actionNext,
                  ),
          ),
          TextButton(
            key: const Key('onboarding-notifications-skip'),
            onPressed: _active && !(_attempting && _working)
                ? widget.onSkip
                : null,
            style: TextButton.styleFrom(minimumSize: const Size.fromHeight(48)),
            child: Text(l.onboardingNotNow),
          ),
        ],
      ),
    );
  }
}
