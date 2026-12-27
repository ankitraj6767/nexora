import 'dart:async';

import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/settings.dart';
import '../../models/app_config.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';
import '../../util/l10n_format.dart';

const _defaultKey = 'privacy.content.default_post_audience';
const _ceilingKey = 'privacy.content.post_visibility_ceiling';

/// Only the current registration's active default-audience step may read or
/// write the private catalogue. The server, not this picker, enforces floors.
class OnboardingPrivacyStep extends StatefulWidget {
  const OnboardingPrivacyStep({
    super.key,
    required this.active,
    required this.scopeCurrent,
    required this.onNext,
    required this.onAttempting,
  });
  final bool active;
  final bool Function() scopeCurrent;
  final VoidCallback onNext;
  final ValueChanged<bool> onAttempting;
  @override
  State<OnboardingPrivacyStep> createState() => _OnboardingPrivacyStepState();
}

class _AudienceBaseline {
  _AudienceBaseline(PrivacySettings catalogue)
    : minor = catalogue.minor,
      setting = catalogue.byKey(_defaultKey),
      ceiling = catalogue.byKey(_ceilingKey);
  final bool minor;
  final PrivacySetting? setting, ceiling;
  PrivacySetting? get editable {
    final row = setting;
    return row != null &&
            row.kind == 'AUDIENCE' &&
            row.canEdit &&
            !row.lockedFor(minor: minor)
        ? row
        : null;
  }

  static bool sameRow(PrivacySetting? a, PrivacySetting? b) {
    if (a == null || b == null) return a == b;
    final aOptions = a.options.toSet(), bOptions = b.options.toSet();
    return a.key == b.key &&
        a.kind == b.kind &&
        a.value == b.value &&
        a.defaultValue == b.defaultValue &&
        a.explicit == b.explicit &&
        aOptions.length == bOptions.length &&
        aOptions.containsAll(bOptions);
  }

  bool matches(_AudienceBaseline other) =>
      minor == other.minor &&
      sameRow(setting, other.setting) &&
      sameRow(ceiling, other.ceiling);
}

class _OnboardingPrivacyStepState extends State<OnboardingPrivacyStep> {
  _AudienceBaseline? _baseline;
  Audience? _audience;
  bool _loading = false, _saving = false, _attempted = false, _retired = false;
  Object? _error;
  String? _review, _floorNotice;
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
  bool _current(int generation) => _active && generation == _generation;
  PrivacySetting? get _setting => _baseline?.editable;
  bool get _editable =>
      _active &&
      !_loading &&
      !_saving &&
      _review == null &&
      _error == null &&
      _setting != null;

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
  void didUpdateWidget(OnboardingPrivacyStep oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.active && !widget.active) {
      _reset();
    } else if (!oldWidget.active && widget.active && _active) {
      _load();
    }
  }

  void _reset() {
    final pending = _attempted && _saving;
    _generation++;
    _baseline = null;
    _audience = null;
    _loading = _saving = _attempted = false;
    _error = _review = _floorNotice = null;
    if (pending) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && !(_attempted && _saving)) widget.onAttempting(false);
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

  void _adopt(_AudienceBaseline baseline) {
    _baseline = baseline;
    _floorNotice = null;
    _audience = null;
    final setting = baseline.editable;
    if (setting != null) {
      for (final audience in Audience.values) {
        if (audience != Audience.custom &&
            audience.wire == setting.value &&
            setting.options.contains(audience.wire)) {
          _audience = audience;
        }
      }
    }
  }

  Future<void> _load() async {
    if (!_active || _saving) return;
    setState(() {
      _reset();
      _loading = true;
    });
    final generation = _generation;
    try {
      final catalogue = await _services.account.privacySettings();
      if (!_current(generation)) return;
      setState(() {
        _adopt(_AudienceBaseline(catalogue));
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

  Future<void> _save() async {
    final baseline = _baseline, setting = _setting, audience = _audience;
    if (!_editable ||
        baseline == null ||
        setting == null ||
        audience == null ||
        !setting.options.contains(audience.wire)) {
      return;
    }
    final generation = ++_generation, l = L10n.of(context);
    setState(() {
      _saving = true;
      _attempted = false;
    });
    try {
      final fresh = _AudienceBaseline(
        await _services.account.privacySettings(),
      );
      if (!_current(generation)) return;
      if (!baseline.matches(fresh) || fresh.editable == null) {
        setState(() {
          _adopt(fresh);
          _review = l.onboardingPrivacyReviewChanged;
        });
        return;
      }
      _AudienceBaseline receipt = fresh;
      if (fresh.setting!.value != audience.wire) {
        _attempted = true;
        widget.onAttempting(true);
        receipt = _AudienceBaseline(
          await _services.account.updatePrivacy({_defaultKey: audience.wire}),
        );
        if (!_current(generation)) return;
      }
      final actual = receipt.editable;
      if (actual == null) {
        throw const FormatException('Default audience unconfirmed');
      }
      setState(() => _adopt(receipt));
      if (actual.value != audience.wire) {
        final actualRank = PrivacySetting.audiences.indexOf(actual.value),
            desiredRank = PrivacySetting.audiences.indexOf(audience.wire);
        if (actualRank > desiredRank && desiredRank >= 0 && _audience != null) {
          // The server narrowed the choice. Show the actual value; only a
          // separate explicit Next may accept it, after a new current read.
          setState(
            () => _floorNotice = l.privacyScreenFloored(
              audienceLabelOf(l, actual.value),
            ),
          );
        } else {
          setState(() => _review = l.onboardingPrivacyReviewUnknown);
        }
        return;
      }
      if (_attempted) widget.onAttempting(false);
      setState(() => _saving = false);
      if (_current(generation)) widget.onNext();
    } catch (_) {
      if (!_current(generation)) return;
      setState(
        () => _review = _attempted
            ? l.onboardingPrivacyReviewUnknown
            : l.onboardingPrivacyReviewChanged,
      );
    } finally {
      if (_current(generation)) {
        if (_attempted) widget.onAttempting(false);
        setState(() => _saving = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!widget.active) return const SizedBox.shrink();
    final l = L10n.of(context),
        colors = context.colors,
        setting = _setting,
        generation = _generation;
    return Padding(
      padding: const EdgeInsets.all(Space.x24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: Space.x16),
          Text(
            l.onboardingPrivacyTitle,
            style: Theme.of(context).textTheme.titleLarge,
          ),
          const SizedBox(height: Space.x8),
          Text(
            l.onboardingPrivacyBody,
            style: TextStyle(color: colors.textMuted, height: 1.45),
          ),
          const SizedBox(height: Space.x20),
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
                    title: l.privacyScreenUnavailableTitle,
                    message: _review!,
                    action: OutlinedButton(
                      onPressed: _saving ? null : _load,
                      child: Text(l.onboardingPrivacyReviewCurrent),
                    ),
                  )
                : _error != null
                ? ErrorStateView(error: _error!, onRetry: _load)
                : setting == null
                ? EmptyStateView(
                    title: l.privacyScreenUnavailableTitle,
                    message: l.privacyScreenUnavailableBody,
                    action: TextButton(
                      onPressed: _active ? _load : null,
                      child: Text(l.actionRetry),
                    ),
                  )
                : RadioGroup<Audience>(
                    groupValue: _audience,
                    onChanged: (value) {
                      if (!_editable ||
                          !_current(generation) ||
                          value == null ||
                          !setting.options.contains(value.wire)) {
                        return;
                      }
                      setState(() {
                        _audience = value;
                        _floorNotice = null;
                      });
                    },
                    child: ListView(
                      children: [
                        for (final value in Audience.values)
                          if (value != Audience.custom &&
                              setting.options.contains(value.wire))
                            RadioListTile<Audience>(
                              key: ValueKey(
                                'onboarding-audience-${value.wire}',
                              ),
                              value: value,
                              enabled: _editable,
                              title: Text(audienceLabelOf(l, value.wire)),
                              subtitle: Text(audienceDescriptionOf(l, value)),
                              contentPadding: EdgeInsets.zero,
                            ),
                      ],
                    ),
                  ),
          ),
          if (_floorNotice != null)
            Padding(
              padding: const EdgeInsetsDirectional.only(bottom: Space.x8),
              child: Semantics(
                liveRegion: true,
                child: Text(
                  _floorNotice!,
                  style: TextStyle(color: colors.textMuted, fontSize: 13),
                ),
              ),
            ),
          FilledButton(
            key: const Key('onboarding-privacy-next'),
            onPressed: _editable && _audience != null ? _save : null,
            child: _saving
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: Colors.white,
                    ),
                  )
                : Text(l.actionNext),
          ),
        ],
      ),
    );
  }
}
