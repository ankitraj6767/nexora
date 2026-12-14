import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/states.dart';

/// Signed-in sessions, with the ability to end them.
///
/// Ending a session takes effect **immediately** rather than at the token's natural expiry, which is what
/// makes this a security control rather than a list. The projection carries no token material at all — it
/// is built for this screen.
class SessionsScreen extends StatefulWidget {
  const SessionsScreen({super.key});

  @override
  State<SessionsScreen> createState() => _SessionsScreenState();
}

typedef _DeviceScope = ({Services services, String userId, int epoch});

class _SessionsScreenState extends State<SessionsScreen> {
  List<SessionInfo> _sessions = const [];
  Object? _error;
  bool _loading = true;
  final _busy = <String>{};
  bool _revokingOthers = false;
  int? _unconfirmedEpoch;
  _DeviceScope? _namedListScope;
  _DeviceScope? _namedUnconfirmed;
  bool _recoveringDevices = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  _DeviceScope? _sessionScope(Services services) {
    final userId = services.session.me?.userId;
    if (userId == null ||
        services.session.status != AuthStatus.signedIn ||
        !services.session.isValidated ||
        !services.api.hasSession) {
      return null;
    }
    return (services: services, userId: userId, epoch: services.api.credentialEpoch);
  }

  bool _unconfirmedFor(Services services) =>
      _unconfirmedEpoch == services.api.credentialEpoch ||
      (_namedUnconfirmed != null && _namedUnconfirmed == _sessionScope(services));

  Future<void> _load() async {
    final services = NexoraScope.of(context);
    final scope = _sessionScope(services);
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final sessions = await services.account.sessions();
      if (!mounted) return;
      setState(() {
        // Record provenance for a named revoke without changing the normal list or bulk result.
        _namedListScope = scope == _sessionScope(services) ? scope : null;
        _sessions = sessions;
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

  Future<void> _revoke(SessionInfo session) async {
    final services = NexoraScope.of(context);
    final scope = _sessionScope(services);
    if (scope == null ||
        scope != _namedListScope ||
        session.current ||
        _loading ||
        _error != null ||
        _revokingOthers ||
        _recoveringDevices ||
        _busy.isNotEmpty ||
        _unconfirmedFor(services)) {
      return;
    }
    final currentDevices = _sessions.where((device) => device.current);
    if (currentDevices.length != 1 || currentDevices.single.sessionId == session.sessionId) return;
    final currentId = currentDevices.single.sessionId;

    bool exactSelection() =>
        mounted &&
        identical(services, NexoraScope.of(context)) &&
        scope == _sessionScope(services) &&
        scope == _namedListScope &&
        _sessions.where((device) => device.current).length == 1 &&
        _sessions.any((device) => device.current && device.sessionId == currentId) &&
        _sessions.where((device) => device.sessionId == session.sessionId).length == 1 &&
        _sessions.any((device) => !device.current && device.sessionId == session.sessionId);
    if (!exactSelection()) return;

    final l10n = L10n.of(context);
    setState(() => _busy.add(session.sessionId));
    try {
      final ok = await confirmDestructive(
        context,
        title: l10n.sessionsScreenEndTitle,
        message: l10n.sessionsScreenEndBody(session.deviceLabel),
        confirmLabel: l10n.sessionsScreenEndConfirm,
        cancelLabel: l10n.actionCancel,
      );
      if (!ok || !exactSelection()) return;
      final confirmed = await services.account.revokeSession(session.sessionId);
      if (!mounted || !exactSelection()) return;
      if (!confirmed) {
        setState(() => _namedUnconfirmed = scope);
        return;
      }
      setState(() {
        _sessions = _sessions.where((device) => device.sessionId != session.sessionId).toList();
      });
      showMessage(context, l10n.sessionsScreenEnded);
    } finally {
      if (mounted) setState(() => _busy.remove(session.sessionId));
    }
  }

  Future<void> _revokeOthers() async {
    if (_revokingOthers || _recoveringDevices || _busy.isNotEmpty) return;
    final services = NexoraScope.of(context);
    final epoch = services.api.credentialEpoch;
    if (_unconfirmedFor(services) || _sessions.where((device) => device.current).length != 1) return;
    final userId = services.session.me?.userId;
    bool current() =>
        mounted &&
        identical(services, NexoraScope.of(context)) &&
        services.session.status == AuthStatus.signedIn &&
        services.session.isValidated &&
        services.api.hasSession &&
        services.api.credentialEpoch == epoch &&
        userId != null &&
        userId == services.session.me?.userId;
    if (!current()) return;
    final l10n = L10n.of(context);
    setState(() => _revokingOthers = true);
    try {
      final ok = await confirmDestructive(
        context,
        title: l10n.sessionsScreenOthersTitle,
        message: l10n.sessionsScreenOthersBody,
        confirmLabel: l10n.sessionsScreenOthersConfirm,
        cancelLabel: l10n.actionCancel,
      );
      if (!ok || !current()) return;
      final count = await services.account.revokeOtherSessions();
      if (!current()) return;
      if (count == null) {
        setState(() => _unconfirmedEpoch = epoch);
        return;
      }
      await _load();
      if (mounted && current()) {
        showMessage(
          context,
          count == 0 ? l10n.sessionsScreenNoOtherRevocations : l10n.sessionsScreenOthersEnded,
        );
      }
    } catch (error) {
      if (mounted && current()) {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (mounted) setState(() => _revokingOthers = false);
    }
  }

  Future<void> _refreshDevices() async {
    if (_revokingOthers || _recoveringDevices || _busy.isNotEmpty) return;
    final services = NexoraScope.of(context);
    final epoch = services.api.credentialEpoch;
    if (!_unconfirmedFor(services)) {
      await _load();
      return;
    }
    final userId = services.session.me?.userId;
    bool current() =>
        mounted &&
        identical(services, NexoraScope.of(context)) &&
        services.session.status == AuthStatus.signedIn &&
        services.session.isValidated &&
        services.api.hasSession &&
        services.api.credentialEpoch == epoch &&
        _unconfirmedFor(services) &&
        userId != null &&
        userId == services.session.me?.userId;
    if (!current()) return;
    final existingCurrent = _sessions.where((device) => device.current);
    if (existingCurrent.length != 1) return;
    setState(() => _recoveringDevices = true);
    try {
      final devices = await services.account.currentSessionsAfterUnconfirmedRevocation(
        existingCurrent.single.sessionId,
      );
      if (!current() || devices == null) return;
      setState(() {
        _sessions = devices;
        _namedListScope = _sessionScope(services);
        _unconfirmedEpoch = null;
        _namedUnconfirmed = null;
      });
    } finally {
      if (mounted) setState(() => _recoveringDevices = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final others = _sessions.where((session) => !session.current).length;
    final services = NexoraScope.of(context);
    final unconfirmed = _unconfirmedFor(services);
    final scope = _sessionScope(services);
    final canEndNamed = scope != null && scope == _namedListScope && _busy.isEmpty;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.settingsSessions)),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : RefreshIndicator(
                  onRefresh: _refreshDevices,
                  child: ListView(
                    children: [
                      SettingsSection(
                        footnote: l10n.sessionsScreenFootnote,
                        children: [
                          for (final session in _sessions)
                            ListTile(
                              leading: Icon(
                                _iconFor(session.platform),
                                color: session.current ? colors.accent : colors.textMuted,
                              ),
                              title: Row(
                                children: [
                                  Flexible(
                                    child: Text(
                                      session.deviceLabel,
                                      overflow: TextOverflow.ellipsis,
                                      style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
                                    ),
                                  ),
                                  if (session.current) ...[
                                    const SizedBox(width: Space.x6),
                                    Pill(
                                      label: l10n.settingsThisDevice,
                                      color: colors.accent,
                                      background: colors.accentSubtle,
                                    ),
                                  ],
                                ],
                              ),
                              subtitle: Text(
                                [
                                  if (session.approximateCity != null) session.approximateCity!,
                                  if (session.lastSeenAt != null)
                                    l10n.sessionsScreenActive(relativeTime(session.lastSeenAt)),
                                  // Shown so a password-only session is distinguishable from one backed by
                                  // a hardware key — which is the whole reason `amr` is surfaced at all.
                                  if (session.authMethods.isNotEmpty)
                                    session.authMethods.map((method) => _methodLabel(l10n, method)).join(' + '),
                                ].join(' · '),
                                style: TextStyle(color: colors.textMuted, fontSize: 12),
                              ),
                              trailing: session.current
                                  ? null
                                  : _busy.contains(session.sessionId)
                                      ? const SizedBox(
                                          width: 18,
                                          height: 18,
                                          child: CircularProgressIndicator(strokeWidth: 2))
                                      : IconButton(
                                          onPressed: _revokingOthers || _recoveringDevices || unconfirmed || !canEndNamed
                                              ? null
                                              : () => _revoke(session),
                                          icon: const Icon(Icons.logout),
                                          iconSize: 18,
                                          tooltip: l10n.sessionsScreenEndTooltip,
                                          color: colors.danger,
                                        ),
                            ),
                        ],
                      ),
                      if (unconfirmed)
                        Padding(
                          padding: const EdgeInsets.symmetric(horizontal: Space.x16),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Semantics(
                                liveRegion: true,
                                child: Text(l10n.sessionsScreenRevocationUnconfirmed),
                              ),
                              TextButton(
                                onPressed: _revokingOthers || _recoveringDevices
                                    ? null
                                    : _refreshDevices,
                                child: Text(l10n.sessionsScreenReloadDevices),
                              ),
                            ],
                          ),
                        ),
                      if (others > 0)
                        Padding(
                          padding: const EdgeInsets.all(Space.x16),
                          child: OutlinedButton.icon(
                            onPressed: _revokingOthers || _busy.isNotEmpty || unconfirmed
                                ? null
                                : _revokeOthers,
                            icon: const Icon(Icons.logout, size: 16),
                            label: Text(l10n.settingsSignOutEverywhere),
                            style: OutlinedButton.styleFrom(foregroundColor: colors.danger),
                          ),
                        ),
                      const SizedBox(height: Space.x24),
                    ],
                  ),
                ),
    );
  }

  static IconData _iconFor(String? platform) => switch (platform?.toLowerCase()) {
        'android' => Icons.phone_android,
        'ios' => Icons.phone_iphone,
        'web' => Icons.language,
        'macos' => Icons.laptop_mac,
        _ => Icons.devices_other,
      };

  static String _methodLabel(L10n l10n, String method) => switch (method) {
        'pwd' => l10n.authPassword,
        'otp' => l10n.sessionsScreenMethodOtp,
        'webauthn' => l10n.sessionsScreenMethodPasskey,
        'recovery' => l10n.sessionsScreenMethodRecovery,
        _ => method,
      };
}
