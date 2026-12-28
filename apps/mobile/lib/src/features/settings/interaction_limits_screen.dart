import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/safety.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/l10n_format.dart';
import '../../widgets/states.dart';

/// Limit interactions — `GET/PUT/DELETE /api/v1/users/me/interaction-limits`.
///
/// For somebody being piled on right now: for 1–28 days, comments from the chosen audience wait in each post's
/// approval list, their messages go to requests, and their mentions stop notifying. The people limited are not
/// told, and their own view of a held comment reads as published — so nothing here promises otherwise.
///
/// Every write's response replaces the local copy, so the status card shows what the server has in force,
/// including the expiry it computed from the moment of saving.
class InteractionLimitsScreen extends StatefulWidget {
  const InteractionLimitsScreen({super.key});

  /// The choices offered inside the server's 1–28.
  static const durations = [1, 3, 7, 14, 21, 28];

  @override
  State<InteractionLimitsScreen> createState() =>
      _InteractionLimitsScreenState();
}

typedef _LimitsReadScope = ({String actor, int session, int epoch});

class _InteractionLimitsScreenState extends State<InteractionLimitsScreen> {
  InteractionLimits _limits = InteractionLimits.off;
  Object? _error;
  bool _loading = true;
  bool _reading = false;
  _LimitsReadScope? _readScope, _readingScope;
  late final Services _services;
  StreamSubscription<void>? _scopeChanges;
  int _generation = 0;
  DialogRoute<bool>? _confirmation;
  NavigatorState? _confirmationNavigator;
  bool _reviewRequired = false;
  bool _saving = false;
  String? _formError;

  int _days = InteractionLimits.defaultDays;
  Set<InteractionSurface> _surfaces = InteractionSurface.values.toSet();
  bool _nonFollowers = true;
  bool _recentFollowers = true;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _services.session.addListener(_syncScope);
    _scopeChanges = _services.api.credentialEpochChanges.listen(
      (_) => _syncScope(),
    );
    _load();
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncScope);
    unawaited(_scopeChanges?.cancel());
    _retireConfirmation();
    super.dispose();
  }

  static final _unavailable = StateError(
    'Interaction limits status could not be confirmed',
  );

  _LimitsReadScope? _currentReadScope() {
    final actor = _services.session.profileCacheOwner;
    if (actor == null ||
        _services.session.status != AuthStatus.signedIn ||
        !_services.session.isValidated ||
        !_services.api.hasSession) {
      return null;
    }
    return (
      actor: actor,
      session: _services.api.sessionGeneration,
      epoch: _services.api.credentialEpoch,
    );
  }

  bool _owns(_LimitsReadScope scope, int generation) =>
      mounted && generation == _generation && scope == _currentReadScope();
  bool get _formCurrent =>
      !_saving &&
      !_reviewRequired &&
      _readScope != null &&
      _owns(_readScope!, _generation);

  void _retireConfirmation() {
    final route = _confirmation, navigator = _confirmationNavigator;
    _confirmation = null;
    _confirmationNavigator = null;
    if (route == null || navigator == null) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (navigator.mounted && route.isActive) navigator.removeRoute(route);
    });
  }

  void _resetForm() {
    _days = InteractionLimits.defaultDays;
    _surfaces = InteractionSurface.values.toSet();
    _nonFollowers = true;
    _recentFollowers = true;
    _formError = null;
  }

  void _syncScope() {
    final captured = _readScope ?? _readingScope;
    if (!mounted || captured == null || captured == _currentReadScope()) return;
    _generation++;
    _retireConfirmation();
    setState(() {
      _readScope = _readingScope = null;
      _limits = InteractionLimits.off;
      _reading = _loading = _saving = _reviewRequired = false;
      _error = _unavailable;
      _resetForm();
    });
  }

  Future<void> _load() async {
    if (_reading || _saving) return;
    final scope = _currentReadScope(), previousScope = _readScope;
    final generation = ++_generation;
    final resetting = _reviewRequired || previousScope != scope;
    setState(() {
      _loading = scope != null;
      _error = scope == null ? _unavailable : null;
      _readScope = null;
      _readingScope = scope;
      _reading = scope != null;
    });
    if (scope == null) return;
    try {
      final limits = await _services.social.interactionLimits();
      if (!_owns(scope, generation)) return;
      setState(() {
        _loading = false;
        if (limits == null) {
          _error = _unavailable;
          return;
        }
        _readScope = scope;
        _limits = limits;
        _reviewRequired = false;
        if (resetting) _resetForm();
        if (limits.active) {
          _surfaces = {...limits.surfaces};
          _nonFollowers = limits.nonFollowers;
          _recentFollowers = limits.recentFollowers;
        }
      });
    } catch (error) {
      if (_owns(scope, generation)) {
        setState(() {
          _loading = false;
          _error = error is ApiException && error.isNetwork
              ? error
              : _unavailable;
        });
      }
    } finally {
      if (_owns(scope, generation)) {
        _reading = false;
        _readingScope = null;
      }
    }
  }

  String _describe(L10n l10n, Object error) {
    if (error is ApiException) {
      if (error.fieldCode('durationDays') == 'OUT_OF_RANGE') {
        return l10n.interactionLimitsErrorRange;
      }
      if (error.fieldCode('nonFollowers') == 'REQUIRED') {
        return l10n.interactionLimitsErrorAudience;
      }
      return error.fieldMessage('durationDays') ??
          error.fieldMessage('nonFollowers') ??
          error.message;
    }
    return describeError(error);
  }

  void _requireReview() {
    setState(() {
      _saving = false;
      _reviewRequired = true;
      _formError = null;
    });
  }

  Future<void> _save() async {
    final scope = _readScope, generation = _generation;
    if (scope == null || !_formCurrent) return;
    final l10n = L10n.of(context);
    if (_surfaces.isEmpty) {
      setState(() => _formError = l10n.interactionLimitsErrorSurface);
      return;
    }
    final days = _days,
        surfaces = Set<InteractionSurface>.unmodifiable(_surfaces);
    final nonFollowers = _nonFollowers, recentFollowers = _recentFollowers;
    setState(() {
      _saving = true;
      _formError = null;
    });
    try {
      final limits = await _services.social.setInteractionLimits(
        durationDays: days,
        surfaces: surfaces,
        nonFollowers: nonFollowers,
        recentFollowers: recentFollowers,
      );
      if (!mounted || !_owns(scope, generation)) return;
      setState(() {
        _limits = limits;
        _saving = false;
      });
      showMessage(context, l10n.interactionLimitsSaved);
    } catch (error) {
      if (!_owns(scope, generation)) return;
      if (error is ApiException &&
          error.code == 'VALIDATION_FAILED' &&
          error.status == 400) {
        setState(() {
          _saving = false;
          _formError = _describe(l10n, error);
        });
      } else {
        _requireReview();
      }
    }
  }

  Future<void> _remove() async {
    final scope = _readScope, generation = _generation;
    if (scope == null || !_formCurrent || !_limits.active) return;
    final l10n = L10n.of(context), colors = context.colors;
    final navigator = Navigator.of(context, rootNavigator: true);
    setState(() => _saving = true);
    final route = DialogRoute<bool>(
      context: context,
      themes: InheritedTheme.capture(from: context, to: navigator.context),
      builder: (ctx) => !_owns(scope, generation)
          ? const SizedBox.shrink()
          : AlertDialog(
              title: Text(l10n.interactionLimitsRemoveTitle),
              content: Text(l10n.interactionLimitsRemoveBody),
              actions: [
                TextButton(
                  onPressed: () => Navigator.of(ctx).pop(false),
                  child: Text(l10n.interactionLimitsKeepOn),
                ),
                TextButton(
                  onPressed: () =>
                      Navigator.of(ctx).pop(_owns(scope, generation)),
                  style: TextButton.styleFrom(foregroundColor: colors.danger),
                  child: Text(l10n.interactionLimitsRemove),
                ),
              ],
            ),
    );
    _confirmation = route;
    _confirmationNavigator = navigator;
    final confirmed = await navigator.push(route);
    if (_confirmation == route) {
      _confirmation = null;
      _confirmationNavigator = null;
    }
    if (!_owns(scope, generation)) return;
    if (confirmed != true) {
      setState(() => _saving = false);
      return;
    }
    try {
      await _services.social.clearInteractionLimits();
      if (!mounted || !_owns(scope, generation)) return;
      setState(() {
        _limits = InteractionLimits.off;
        _saving = false;
      });
      showMessage(context, l10n.interactionLimitsRemoved);
    } catch (_) {
      if (_owns(scope, generation)) _requireReview();
    }
  }

  String _surfaceLabel(L10n l10n, InteractionSurface surface) =>
      switch (surface) {
        InteractionSurface.comments => l10n.interactionLimitsComments,
        InteractionSurface.messages => l10n.interactionLimitsMessages,
        InteractionSurface.mentions => l10n.interactionLimitsMentions,
      };

  String _surfaceHelp(L10n l10n, InteractionSurface surface) =>
      switch (surface) {
        InteractionSurface.comments => l10n.interactionLimitsCommentsHelp,
        InteractionSurface.messages => l10n.interactionLimitsMessagesHelp,
        InteractionSurface.mentions => l10n.interactionLimitsMentionsHelp,
      };

  Widget _status(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final limits = _limits, generation = _generation;
    final audience = [
      if (limits.nonFollowers) l10n.interactionLimitsNonFollowers,
      if (limits.recentFollowers) l10n.interactionLimitsRecentFollowers,
    ];
    return Container(
      key: const Key('interaction-limits-status'),
      padding: const EdgeInsets.all(Space.x16),
      decoration: BoxDecoration(
        color: limits.active ? colors.accentSubtle : colors.surfaceSunken,
        borderRadius: BorderRadius.circular(Radii.md),
        border: Border.all(color: colors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            l10n.interactionLimitsStatusTitle,
            style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
          ),
          const SizedBox(height: Space.x6),
          if (!limits.active)
            Text(
              l10n.interactionLimitsStatusOff,
              style: TextStyle(color: colors.textMuted),
            )
          else ...[
            Text(
              limits.expiresAt == null
                  ? l10n.interactionLimitsStatusOnOpen
                  : l10n.interactionLimitsStatusOn(
                      dateTimeOf(context, limits.expiresAt!),
                    ),
            ),
            const SizedBox(height: Space.x6),
            Text(
              '${l10n.interactionLimitsWhatLabel}: ${[for (final surface in InteractionSurface.values)
                if (limits.surfaces.contains(surface)) _surfaceLabel(l10n, surface)].join(', ')}',
              style: TextStyle(color: colors.textMuted, fontSize: 13),
            ),
            Text(
              '${l10n.interactionLimitsWhoLabel}: ${audience.join(', ')}',
              style: TextStyle(color: colors.textMuted, fontSize: 13),
            ),
            if (limits.enabledAt != null)
              Text(
                l10n.interactionLimitsSince(
                  dateTimeOf(context, limits.enabledAt!),
                ),
                style: TextStyle(color: colors.textMuted, fontSize: 13),
              ),
            const SizedBox(height: Space.x8),
            Align(
              alignment: AlignmentDirectional.centerEnd,
              child: OutlinedButton(
                key: const Key('interaction-limits-remove'),
                onPressed: _formCurrent
                    ? () {
                        if (generation == _generation) _remove();
                      }
                    : null,
                child: Text(l10n.interactionLimitsRemove),
              ),
            ),
          ],
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final generation = _generation;
    final verified = _readScope != null && _owns(_readScope!, generation);

    return Scaffold(
      appBar: AppBar(title: Text(l10n.interactionLimitsTitle)),
      body: _loading
          ? const LoadingState()
          : _error != null || !verified
          ? ErrorStateView(error: _error ?? _unavailable, onRetry: _load)
          : _reviewRequired
          ? EmptyStateView(
              title: l10n.interactionLimitsTitle,
              message: l10n.interactionLimitsReviewUnknown,
              icon: Icons.sync_problem,
              action: OutlinedButton(
                onPressed: _load,
                child: Text(l10n.interactionLimitsReviewCurrent),
              ),
            )
          : ListView(
              key: ValueKey(_generation),
              padding: const EdgeInsets.all(Space.x16),
              children: [
                Text(
                  l10n.interactionLimitsLead,
                  style: TextStyle(
                    color: colors.textMuted,
                    fontSize: 13,
                    height: 1.45,
                  ),
                ),
                const SizedBox(height: Space.x16),
                _status(context),
                const SizedBox(height: Space.x24),
                DropdownButtonFormField<int>(
                  key: const Key('interaction-limits-duration'),
                  initialValue: _days,
                  isExpanded: true,
                  decoration: InputDecoration(
                    labelText: l10n.interactionLimitsDurationLabel,
                    helperText: l10n.interactionLimitsDurationHint,
                    helperMaxLines: 3,
                  ),
                  items: [
                    for (final days in InteractionLimitsScreen.durations)
                      DropdownMenuItem(
                        value: days,
                        child: Text(l10n.interactionLimitsDays(days)),
                      ),
                  ],
                  onChanged: !_formCurrent
                      ? null
                      : (value) {
                          if (_formCurrent && generation == _generation) {
                            setState(
                              () => _days =
                                  value ?? InteractionLimits.defaultDays,
                            );
                          }
                        },
                ),
                const SizedBox(height: Space.x24),
                Text(
                  l10n.interactionLimitsWhatLabel,
                  style: const TextStyle(
                    fontWeight: FontWeight.w600,
                    fontSize: 14,
                  ),
                ),
                for (final surface in InteractionSurface.values)
                  CheckboxListTile(
                    key: Key('interaction-limits-${surface.wire}'),
                    contentPadding: EdgeInsets.zero,
                    controlAffinity: ListTileControlAffinity.leading,
                    value: _surfaces.contains(surface),
                    title: Text(_surfaceLabel(l10n, surface)),
                    subtitle: Text(
                      _surfaceHelp(l10n, surface),
                      style: TextStyle(color: colors.textMuted, fontSize: 12),
                    ),
                    onChanged: !_formCurrent
                        ? null
                        : (on) {
                            if (!_formCurrent || generation != _generation) {
                              return;
                            }
                            setState(() {
                              _formError = null;
                              _surfaces = on == true
                                  ? {..._surfaces, surface}
                                  : _surfaces
                                        .where((s) => s != surface)
                                        .toSet();
                            });
                          },
                  ),
                const SizedBox(height: Space.x16),
                Text(
                  l10n.interactionLimitsWhoLabel,
                  style: const TextStyle(
                    fontWeight: FontWeight.w600,
                    fontSize: 14,
                  ),
                ),
                SwitchListTile(
                  key: const Key('interaction-limits-non-followers'),
                  contentPadding: EdgeInsets.zero,
                  value: _nonFollowers,
                  title: Text(l10n.interactionLimitsNonFollowers),
                  subtitle: Text(
                    l10n.interactionLimitsNonFollowersHelp,
                    style: TextStyle(color: colors.textMuted, fontSize: 12),
                  ),
                  onChanged: !_formCurrent
                      ? null
                      : (on) {
                          if (_formCurrent && generation == _generation) {
                            setState(() => _nonFollowers = on);
                          }
                        },
                ),
                SwitchListTile(
                  key: const Key('interaction-limits-recent-followers'),
                  contentPadding: EdgeInsets.zero,
                  value: _recentFollowers,
                  title: Text(l10n.interactionLimitsRecentFollowers),
                  subtitle: Text(
                    l10n.interactionLimitsRecentFollowersHelp,
                    style: TextStyle(color: colors.textMuted, fontSize: 12),
                  ),
                  onChanged: !_formCurrent
                      ? null
                      : (on) {
                          if (_formCurrent && generation == _generation) {
                            setState(() => _recentFollowers = on);
                          }
                        },
                ),
                const SizedBox(height: Space.x12),
                Text(
                  l10n.interactionLimitsSilentNote,
                  style: TextStyle(
                    color: colors.textMuted,
                    fontSize: 12,
                    height: 1.4,
                  ),
                ),
                if (_formError != null) ...[
                  const SizedBox(height: Space.x12),
                  Semantics(
                    liveRegion: true,
                    child: Text(
                      _formError!,
                      key: const Key('interaction-limits-error'),
                      style: TextStyle(color: colors.danger, fontSize: 13),
                    ),
                  ),
                ],
                const SizedBox(height: Space.x16),
                Align(
                  alignment: AlignmentDirectional.centerEnd,
                  child: FilledButton(
                    key: const Key('interaction-limits-save'),
                    onPressed: _formCurrent
                        ? () {
                            if (generation == _generation) _save();
                          }
                        : null,
                    child: Text(
                      _saving
                          ? l10n.interactionLimitsSaving
                          : _limits.active
                          ? l10n.interactionLimitsUpdate
                          : l10n.interactionLimitsTurnOn,
                    ),
                  ),
                ),
                const SizedBox(height: Space.x24),
              ],
            ),
    );
  }
}
