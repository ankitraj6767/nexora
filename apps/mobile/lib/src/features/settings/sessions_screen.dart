import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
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

class _SessionsScreenState extends State<SessionsScreen> {
  List<SessionInfo> _sessions = const [];
  Object? _error;
  bool _loading = true;
  final _busy = <String>{};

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
      final sessions = await NexoraScope.of(context).account.sessions();
      if (!mounted) return;
      setState(() {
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
    final ok = await confirmDestructive(
      context,
      title: 'End this session?',
      message: 'Whoever is using ${session.deviceLabel} will be signed out immediately.',
      confirmLabel: 'End session',
    );
    if (!ok || !mounted) return;

    setState(() => _busy.add(session.sessionId));
    try {
      await NexoraScope.of(context).account.revokeSession(session.sessionId);
      await _load();
      if (mounted) showMessage(context, 'Session ended');
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _busy.remove(session.sessionId));
    }
  }

  Future<void> _revokeOthers() async {
    final ok = await confirmDestructive(
      context,
      title: 'Sign out everywhere else?',
      message: 'Every other signed-in device will be signed out. This one stays signed in.',
      confirmLabel: 'Sign out others',
    );
    if (!ok || !mounted) return;
    try {
      await NexoraScope.of(context).account.revokeOtherSessions();
      await _load();
      if (mounted) showMessage(context, 'Other sessions ended');
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final others = _sessions.where((session) => !session.current).length;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.settingsSessions)),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : RefreshIndicator(
                  onRefresh: _load,
                  child: ListView(
                    children: [
                      SettingsSection(
                        footnote: 'Locations are approximate and come from the network address, not from '
                            'your phone\u2019s location.',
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
                                    'Active ${relativeTime(session.lastSeenAt)}',
                                  // Shown so a password-only session is distinguishable from one backed by
                                  // a hardware key — which is the whole reason `amr` is surfaced at all.
                                  if (session.authMethods.isNotEmpty)
                                    session.authMethods.map(_methodLabel).join(' + '),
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
                                          onPressed: () => _revoke(session),
                                          icon: const Icon(Icons.logout),
                                          iconSize: 18,
                                          tooltip: 'End this session',
                                          color: colors.danger,
                                        ),
                            ),
                        ],
                      ),
                      if (others > 0)
                        Padding(
                          padding: const EdgeInsets.all(Space.x16),
                          child: OutlinedButton.icon(
                            onPressed: _revokeOthers,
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

  static String _methodLabel(String method) => switch (method) {
        'pwd' => 'Password',
        'otp' => 'Authenticator code',
        'webauthn' => 'Passkey',
        'recovery' => 'Recovery code',
        _ => method,
      };
}
