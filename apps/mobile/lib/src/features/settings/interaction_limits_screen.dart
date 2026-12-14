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
  State<InteractionLimitsScreen> createState() => _InteractionLimitsScreenState();
}

typedef _LimitsReadScope = ({Services services, String actor, int epoch});

class _InteractionLimitsScreenState extends State<InteractionLimitsScreen> {
  InteractionLimits _limits = InteractionLimits.off;
  Object? _error;
  bool _loading = true;
  bool _reading = false;
  _LimitsReadScope? _readScope;
  bool _saving = false;
  String? _formError;

  int _days = InteractionLimits.defaultDays;
  Set<InteractionSurface> _surfaces = InteractionSurface.values.toSet();
  bool _nonFollowers = true;
  bool _recentFollowers = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  static final _unavailable = StateError('Interaction limits status could not be confirmed');

  _LimitsReadScope? _currentReadScope(Services services) {
    final actor = services.session.me?.userId;
    if (actor == null ||
        services.session.status != AuthStatus.signedIn ||
        !services.session.isValidated ||
        !services.api.hasSession) {
      return null;
    }
    return (services: services, actor: actor, epoch: services.api.credentialEpoch);
  }

  Future<void> _load() async {
    if (_reading) return;
    final services = NexoraScope.of(context);
    final scope = _currentReadScope(services);
    final previousScope = _readScope;
    _reading = true;
    setState(() {
      _loading = true;
      _error = null;
      _readScope = null;
    });
    try {
      final limits = scope == null ? null : await services.social.interactionLimits();
      if (!mounted) return;
      if (limits == null || scope != _currentReadScope(NexoraScope.of(context))) {
        setState(() {
          _error = _unavailable;
          _loading = false;
        });
        return;
      }
      setState(() {
        _readScope = scope;
        _limits = limits;
        if (scope != previousScope) {
          // A different verified session must not inherit a prior form.
          _days = InteractionLimits.defaultDays;
          _surfaces = InteractionSurface.values.toSet();
          _nonFollowers = true;
          _recentFollowers = true;
          _formError = null;
        }
        if (limits.active) {
          // Editing starts from what is in force, so "update" changes one thing rather than resetting the rest.
          _surfaces = {...limits.surfaces};
          _nonFollowers = limits.nonFollowers;
          _recentFollowers = limits.recentFollowers;
        }
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      final stillCurrent = scope != null && scope == _currentReadScope(NexoraScope.of(context));
      setState(() {
        _error = stillCurrent && error is ApiException && error.isNetwork ? error : _unavailable;
        _loading = false;
      });
    } finally {
      _reading = false;
    }
  }

  String _describe(L10n l10n, Object error) {
    if (error is ApiException) {
      if (error.fieldCode('durationDays') == 'OUT_OF_RANGE') return l10n.interactionLimitsErrorRange;
      if (error.fieldCode('nonFollowers') == 'REQUIRED') return l10n.interactionLimitsErrorAudience;
      return error.fieldMessage('durationDays') ?? error.fieldMessage('nonFollowers') ?? error.message;
    }
    return describeError(error);
  }

  Future<void> _save() async {
    final l10n = L10n.of(context);
    if (_surfaces.isEmpty) {
      // The server reads an empty list as "all three"; refusing here is the only honest option.
      setState(() => _formError = l10n.interactionLimitsErrorSurface);
      return;
    }
    setState(() {
      _saving = true;
      _formError = null;
    });
    try {
      final limits = await NexoraScope.of(context).social.setInteractionLimits(
            durationDays: _days,
            surfaces: _surfaces,
            nonFollowers: _nonFollowers,
            recentFollowers: _recentFollowers,
          );
      if (!mounted) return;
      setState(() {
        _limits = limits;
        _saving = false;
      });
      showMessage(context, l10n.interactionLimitsSaved);
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        _formError = _describe(l10n, error);
      });
    }
  }

  Future<void> _remove() async {
    final l10n = L10n.of(context);
    final ok = await confirmDestructive(
      context,
      title: l10n.interactionLimitsRemoveTitle,
      message: l10n.interactionLimitsRemoveBody,
      confirmLabel: l10n.interactionLimitsRemove,
      cancelLabel: l10n.interactionLimitsKeepOn,
    );
    if (!ok || !mounted) return;
    setState(() => _saving = true);
    try {
      await NexoraScope.of(context).social.clearInteractionLimits();
      if (!mounted) return;
      setState(() {
        _limits = InteractionLimits.off;
        _saving = false;
      });
      showMessage(context, l10n.interactionLimitsRemoved);
    } catch (error) {
      if (!mounted) return;
      setState(() => _saving = false);
      showMessage(context, _describe(l10n, error), isError: true);
    }
  }

  String _surfaceLabel(L10n l10n, InteractionSurface surface) => switch (surface) {
        InteractionSurface.comments => l10n.interactionLimitsComments,
        InteractionSurface.messages => l10n.interactionLimitsMessages,
        InteractionSurface.mentions => l10n.interactionLimitsMentions,
      };

  String _surfaceHelp(L10n l10n, InteractionSurface surface) => switch (surface) {
        InteractionSurface.comments => l10n.interactionLimitsCommentsHelp,
        InteractionSurface.messages => l10n.interactionLimitsMessagesHelp,
        InteractionSurface.mentions => l10n.interactionLimitsMentionsHelp,
      };

  Widget _status(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final limits = _limits;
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
            Text(l10n.interactionLimitsStatusOff, style: TextStyle(color: colors.textMuted))
          else ...[
            Text(limits.expiresAt == null
                ? l10n.interactionLimitsStatusOnOpen
                : l10n.interactionLimitsStatusOn(dateTimeOf(context, limits.expiresAt!))),
            const SizedBox(height: Space.x6),
            Text(
              '${l10n.interactionLimitsWhatLabel}: ${[
                for (final surface in InteractionSurface.values)
                  if (limits.surfaces.contains(surface)) _surfaceLabel(l10n, surface),
              ].join(', ')}',
              style: TextStyle(color: colors.textMuted, fontSize: 13),
            ),
            Text(
              '${l10n.interactionLimitsWhoLabel}: ${audience.join(', ')}',
              style: TextStyle(color: colors.textMuted, fontSize: 13),
            ),
            if (limits.enabledAt != null)
              Text(
                l10n.interactionLimitsSince(dateTimeOf(context, limits.enabledAt!)),
                style: TextStyle(color: colors.textMuted, fontSize: 13),
              ),
            const SizedBox(height: Space.x8),
            Align(
              alignment: AlignmentDirectional.centerEnd,
              child: OutlinedButton(
                key: const Key('interaction-limits-remove'),
                onPressed: _saving ? null : _remove,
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
    final current = _currentReadScope(NexoraScope.of(context));
    final verified = _readScope != null && _readScope == current;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.interactionLimitsTitle)),
      body: _loading
          ? const LoadingState()
          : _error != null || !verified
              ? ErrorStateView(error: _error ?? _unavailable, onRetry: _load)
              : ListView(
                  padding: const EdgeInsets.all(Space.x16),
                  children: [
                    Text(
                      l10n.interactionLimitsLead,
                      style: TextStyle(color: colors.textMuted, fontSize: 13, height: 1.45),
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
                          DropdownMenuItem(value: days, child: Text(l10n.interactionLimitsDays(days))),
                      ],
                      onChanged: (value) =>
                          setState(() => _days = value ?? InteractionLimits.defaultDays),
                    ),
                    const SizedBox(height: Space.x24),
                    Text(l10n.interactionLimitsWhatLabel,
                        style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14)),
                    for (final surface in InteractionSurface.values)
                      CheckboxListTile(
                        key: Key('interaction-limits-${surface.wire}'),
                        contentPadding: EdgeInsets.zero,
                        controlAffinity: ListTileControlAffinity.leading,
                        value: _surfaces.contains(surface),
                        title: Text(_surfaceLabel(l10n, surface)),
                        subtitle: Text(_surfaceHelp(l10n, surface),
                            style: TextStyle(color: colors.textMuted, fontSize: 12)),
                        onChanged: (on) => setState(() {
                          _formError = null;
                          _surfaces = on == true
                              ? {..._surfaces, surface}
                              : _surfaces.where((s) => s != surface).toSet();
                        }),
                      ),
                    const SizedBox(height: Space.x16),
                    Text(l10n.interactionLimitsWhoLabel,
                        style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14)),
                    SwitchListTile(
                      key: const Key('interaction-limits-non-followers'),
                      contentPadding: EdgeInsets.zero,
                      value: _nonFollowers,
                      title: Text(l10n.interactionLimitsNonFollowers),
                      subtitle: Text(l10n.interactionLimitsNonFollowersHelp,
                          style: TextStyle(color: colors.textMuted, fontSize: 12)),
                      onChanged: (on) => setState(() => _nonFollowers = on),
                    ),
                    SwitchListTile(
                      key: const Key('interaction-limits-recent-followers'),
                      contentPadding: EdgeInsets.zero,
                      value: _recentFollowers,
                      title: Text(l10n.interactionLimitsRecentFollowers),
                      subtitle: Text(l10n.interactionLimitsRecentFollowersHelp,
                          style: TextStyle(color: colors.textMuted, fontSize: 12)),
                      onChanged: (on) => setState(() => _recentFollowers = on),
                    ),
                    const SizedBox(height: Space.x12),
                    Text(
                      l10n.interactionLimitsSilentNote,
                      style: TextStyle(color: colors.textMuted, fontSize: 12, height: 1.4),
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
                        onPressed: _saving ? null : _save,
                        child: Text(_saving
                            ? l10n.interactionLimitsSaving
                            : _limits.active
                                ? l10n.interactionLimitsUpdate
                                : l10n.interactionLimitsTurnOn),
                      ),
                    ),
                    const SizedBox(height: Space.x24),
                  ],
                ),
    );
  }
}
