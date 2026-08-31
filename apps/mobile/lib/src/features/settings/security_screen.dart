import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/states.dart';

/// Password, two-factor, passkeys and sign-in history.
class SecurityScreen extends StatefulWidget {
  const SecurityScreen({super.key});

  @override
  State<SecurityScreen> createState() => _SecurityScreenState();
}

class _SecurityScreenState extends State<SecurityScreen> {
  Map<String, dynamic> _mfa = const {};
  List<Map<String, dynamic>> _passkeys = const [];
  List<SignInEvent> _signIns = const [];
  Object? _error;
  bool _loading = true;

  bool get _totpEnrolled => _mfa['totpEnrolled'] as bool? ?? _mfa['totp'] as bool? ?? false;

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
    final services = NexoraScope.of(context);
    try {
      final mfa = await services.account.mfaStatus();
      // Both of these are allowed to be empty rather than fatal: a deployment without WebAuthn configured
      // has no passkeys, and sign-in history may be gated by policy.
      final passkeys = await services.account.passkeys().catchError((_) => <Map<String, dynamic>>[]);
      final signIns = await services.account.signIns().catchError((_) => <SignInEvent>[]);
      if (!mounted) return;
      setState(() {
        _mfa = mfa;
        _passkeys = passkeys;
        _signIns = signIns;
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

  Future<void> _changePassword() async {
    final result = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (context) => const _ChangePasswordSheet(),
    );
    if (result == true && mounted) {
      showMessage(context, 'Password changed. Other sessions were signed out.');
      await _load();
    }
  }

  Future<void> _enrolTotp() async {
    final services = NexoraScope.of(context);
    try {
      final enrolment = await services.account.beginTotpEnrolment();
      if (!mounted) return;
      final codes = await showModalBottomSheet<List<String>>(
        context: context,
        isScrollControlled: true,
        builder: (context) => _TotpEnrolmentSheet(enrolment: enrolment),
      );
      if (codes != null && mounted) {
        await _showRecoveryCodes(codes);
        await _load();
      }
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _showRecoveryCodes(List<String> codes) async {
    if (codes.isEmpty) return;
    await showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (context) => AlertDialog(
        title: const Text('Save your recovery codes'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Each code works once. They are the only way back in if you lose your authenticator, '
              'and we cannot show them again.',
              style: TextStyle(fontSize: 13, height: 1.4),
            ),
            const SizedBox(height: Space.x12),
            SelectableText(
              codes.join('\n'),
              style: const TextStyle(fontFamily: 'monospace', fontSize: 13, height: 1.6),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () async {
              await Clipboard.setData(ClipboardData(text: codes.join('\n')));
              if (context.mounted) Navigator.of(context).pop();
            },
            child: const Text('Copy and close'),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: const Text('I\u2019ve saved them'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final capabilities = NexoraScope.of(context).config.config;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.settingsSecurity)),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : RefreshIndicator(
                  onRefresh: _load,
                  child: ListView(
                    children: [
                      SettingsSection(
                        title: 'Password',
                        children: [
                          ListTile(
                            onTap: _changePassword,
                            leading: const Icon(Icons.password),
                            title: Text(l10n.settingsChangePassword),
                            subtitle: Text(
                              'Signs out your other devices',
                              style: TextStyle(color: colors.textMuted, fontSize: 12),
                            ),
                            trailing: const Icon(Icons.chevron_right),
                          ),
                        ],
                      ),
                      SettingsSection(
                        title: l10n.settingsTwoFactor,
                        footnote: _totpEnrolled
                            ? 'You\u2019ll be asked for a code each time you sign in on a new device.'
                            : 'An authenticator app gives you a fresh six-digit code every 30 seconds.',
                        children: [
                          ListTile(
                            leading: Icon(
                              _totpEnrolled ? Icons.verified_user : Icons.shield_outlined,
                              color: _totpEnrolled ? colors.success : colors.textMuted,
                            ),
                            title: const Text('Authenticator app'),
                            subtitle: Text(
                              _totpEnrolled ? 'On' : 'Off',
                              style: TextStyle(color: colors.textMuted, fontSize: 12),
                            ),
                            trailing: _totpEnrolled
                                ? TextButton(
                                    onPressed: () => _disableTotp(),
                                    style: TextButton.styleFrom(foregroundColor: colors.danger),
                                    child: const Text('Turn off'),
                                  )
                                : TextButton(
                                    onPressed: _enrolTotp,
                                    child: const Text('Set up'),
                                  ),
                          ),
                          if (_totpEnrolled)
                            ListTile(
                              leading: const Icon(Icons.vpn_key_outlined),
                              title: const Text('Recovery codes'),
                              subtitle: Text(
                                'Generate a new set. The old ones stop working.',
                                style: TextStyle(color: colors.textMuted, fontSize: 12),
                              ),
                              trailing: TextButton(
                                onPressed: () async {
                                  final account = NexoraScope.of(context).account;
                                  try {
                                    final codes = await account.regenerateRecoveryCodes();
                                    if (mounted) await _showRecoveryCodes(codes);
                                  } catch (error) {
                                    if (context.mounted) {
                                      showMessage(context, describeError(error), isError: true);
                                    }
                                  }
                                },
                                child: const Text('Regenerate'),
                              ),
                            ),
                        ],
                      ),
                      SettingsSection(
                        title: l10n.settingsPasskeys,
                        // Stated rather than shown as a broken button. Registering a passkey needs a
                        // platform authenticator binding this app does not implement yet; the web client
                        // performs enrolment. Offering "Add passkey" here would be an affordance that
                        // cannot complete, which brief §69 rules out.
                        footnote: capabilities.capability('webauthn')
                            ? 'Passkeys can be added from the web app. You can remove them here.'
                            : 'Passkeys are not enabled on this server.',
                        children: [
                          if (_passkeys.isEmpty)
                            ListTile(
                              leading: const Icon(Icons.key_off_outlined),
                              title: const Text('No passkeys'),
                              subtitle: Text(
                                'Nothing registered on this account',
                                style: TextStyle(color: colors.textMuted, fontSize: 12),
                              ),
                            )
                          else
                            for (final passkey in _passkeys)
                              ListTile(
                                leading: const Icon(Icons.key),
                                title: Text(
                                  (passkey['label'] as String?) ??
                                      (passkey['deviceName'] as String?) ??
                                      'Passkey',
                                  style: const TextStyle(fontSize: 14),
                                ),
                                subtitle: Text(
                                  'Added ${shortDate(DateTime.tryParse((passkey['createdAt'] as String?) ?? ''))}',
                                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                                ),
                                trailing: IconButton(
                                  onPressed: () => _removePasskey(passkey),
                                  icon: const Icon(Icons.delete_outline),
                                  iconSize: 18,
                                  color: colors.danger,
                                  tooltip: 'Remove',
                                ),
                              ),
                        ],
                      ),
                      SettingsSection(
                        title: l10n.settingsSignInHistory,
                        footnote: 'A sign-in you don\u2019t recognise is worth changing your password over.',
                        children: [
                          if (_signIns.isEmpty)
                            const ListTile(title: Text('Nothing recorded yet'))
                          else
                            for (final event in _signIns.take(15))
                              ListTile(
                                dense: true,
                                leading: Icon(
                                  event.failed ? Icons.error_outline : Icons.check_circle_outline,
                                  size: 18,
                                  color: event.failed ? colors.danger : colors.success,
                                ),
                                title: Text(
                                  event.failed ? 'Failed sign-in' : 'Signed in',
                                  style: const TextStyle(fontSize: 13),
                                ),
                                subtitle: Text(
                                  [
                                    if (event.approximateCity != null) event.approximateCity!,
                                    if (event.platform != null) event.platform!,
                                    relativeTime(event.at),
                                  ].where((part) => part.isNotEmpty).join(' · '),
                                  style: TextStyle(color: colors.textMuted, fontSize: 11),
                                ),
                              ),
                        ],
                      ),
                      SettingsSection(
                        children: [
                          ListTile(
                            onTap: () => context.push('/settings/sessions'),
                            leading: const Icon(Icons.devices),
                            title: Text(l10n.settingsSessions),
                            trailing: const Icon(Icons.chevron_right),
                          ),
                        ],
                      ),
                      const SizedBox(height: Space.x32),
                    ],
                  ),
                ),
    );
  }

  Future<void> _disableTotp() async {
    final controller = TextEditingController();
    final password = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Turn off two-factor?'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text(
              'Your account will be protected by your password alone. Enter it to confirm.',
              style: TextStyle(fontSize: 13, height: 1.4),
            ),
            const SizedBox(height: Space.x12),
            TextField(
              controller: controller,
              obscureText: true,
              autofocus: true,
              decoration: const InputDecoration(labelText: 'Password'),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: const Text('Cancel'),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(controller.text),
            child: const Text('Turn off'),
          ),
        ],
      ),
    );
    controller.dispose();
    if (password == null || password.isEmpty || !mounted) return;

    try {
      await NexoraScope.of(context).account.disableTotp(password: password);
      await _load();
      if (mounted) showMessage(context, 'Two-factor turned off');
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _removePasskey(Map<String, dynamic> passkey) async {
    final id = (passkey['credentialId'] as String?) ?? (passkey['id'] as String?);
    if (id == null) return;
    final ok = await confirmDestructive(
      context,
      title: 'Remove this passkey?',
      message: 'You won\u2019t be able to sign in with it any more.',
      confirmLabel: 'Remove',
    );
    if (!ok || !mounted) return;
    try {
      await NexoraScope.of(context).account.removePasskey(id);
      await _load();
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }
}

class _ChangePasswordSheet extends StatefulWidget {
  const _ChangePasswordSheet();

  @override
  State<_ChangePasswordSheet> createState() => _ChangePasswordSheetState();
}

class _ChangePasswordSheetState extends State<_ChangePasswordSheet> {
  final _formKey = GlobalKey<FormState>();
  final _current = TextEditingController();
  final _next = TextEditingController();
  final _confirm = TextEditingController();
  bool _busy = false;

  @override
  void dispose() {
    _current.dispose();
    _next.dispose();
    _confirm.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    setState(() => _busy = true);
    try {
      await NexoraScope.of(context)
          .account
          .changePassword(currentPassword: _current.text, newPassword: _next.text);
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } catch (error) {
      if (!mounted) return;
      setState(() => _busy = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.only(
          left: Space.x20,
          right: Space.x20,
          top: Space.x20,
          bottom: MediaQuery.of(context).viewInsets.bottom + Space.x20,
        ),
        child: Form(
          key: _formKey,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('Change password', style: Theme.of(context).textTheme.titleMedium),
              const SizedBox(height: Space.x16),
              TextFormField(
                controller: _current,
                obscureText: true,
                enabled: !_busy,
                decoration: const InputDecoration(labelText: 'Current password'),
                validator: (value) =>
                    (value?.isEmpty ?? true) ? 'Enter your current password.' : null,
              ),
              const SizedBox(height: Space.x12),
              TextFormField(
                controller: _next,
                obscureText: true,
                enabled: !_busy,
                decoration: const InputDecoration(labelText: 'New password'),
                validator: (value) =>
                    (value?.length ?? 0) < 10 ? 'Use at least 10 characters.' : null,
              ),
              const SizedBox(height: Space.x12),
              TextFormField(
                controller: _confirm,
                obscureText: true,
                enabled: !_busy,
                decoration: const InputDecoration(labelText: 'Confirm new password'),
                validator: (value) => value == _next.text ? null : 'These don\u2019t match.',
              ),
              const SizedBox(height: Space.x20),
              FilledButton(
                onPressed: _busy ? null : _submit,
                child: _busy
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                      )
                    : const Text('Change password'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// TOTP enrolment: shows the secret, then requires a working code before activating it.
///
/// Two steps on purpose. A one-step enrolment activates a secret the user may have mistyped into their
/// authenticator, and the first they learn of it is being locked out of their own account.
class _TotpEnrolmentSheet extends StatefulWidget {
  const _TotpEnrolmentSheet({required this.enrolment});

  final Map<String, dynamic> enrolment;

  @override
  State<_TotpEnrolmentSheet> createState() => _TotpEnrolmentSheetState();
}

class _TotpEnrolmentSheetState extends State<_TotpEnrolmentSheet> {
  final _code = TextEditingController();
  bool _busy = false;

  @override
  void dispose() {
    _code.dispose();
    super.dispose();
  }

  Future<void> _confirm() async {
    final code = _code.text.trim();
    if (code.isEmpty) return;
    setState(() => _busy = true);
    try {
      final codes = await NexoraScope.of(context).account.confirmTotp(code);
      if (!mounted) return;
      Navigator.of(context).pop(codes);
    } catch (error) {
      if (!mounted) return;
      setState(() => _busy = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final secret = (widget.enrolment['secret'] as String?) ?? '';
    final uri = (widget.enrolment['otpauthUri'] as String?) ??
        (widget.enrolment['uri'] as String?) ??
        '';

    return SafeArea(
      child: Padding(
        padding: EdgeInsets.only(
          left: Space.x20,
          right: Space.x20,
          top: Space.x20,
          bottom: MediaQuery.of(context).viewInsets.bottom + Space.x20,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text('Set up two-factor', style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: Space.x8),
            Text(
              'Add this key to your authenticator app, then enter the code it shows.',
              style: TextStyle(color: colors.textMuted, fontSize: 13, height: 1.4),
            ),
            const SizedBox(height: Space.x16),
            Container(
              padding: const EdgeInsets.all(Space.x12),
              decoration: BoxDecoration(
                color: colors.surfaceSunken,
                borderRadius: BorderRadius.circular(Radii.md),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  // Selectable so it can be pasted into an authenticator on the same device. A QR code
                  // would need a rendering dependency; the key is what the app actually consumes.
                  SelectableText(
                    secret,
                    style: const TextStyle(fontFamily: 'monospace', fontSize: 14, letterSpacing: 1.2),
                  ),
                  if (uri.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.only(top: Space.x8),
                      child: TextButton.icon(
                        onPressed: () async {
                          await Clipboard.setData(ClipboardData(text: uri));
                          if (context.mounted) showMessage(context, 'Setup link copied');
                        },
                        icon: const Icon(Icons.copy, size: 14),
                        label: const Text('Copy setup link', style: TextStyle(fontSize: 12)),
                        style: TextButton.styleFrom(visualDensity: VisualDensity.compact),
                      ),
                    ),
                ],
              ),
            ),
            const SizedBox(height: Space.x16),
            TextField(
              controller: _code,
              keyboardType: TextInputType.number,
              autofocus: true,
              enabled: !_busy,
              decoration: const InputDecoration(labelText: 'Six-digit code'),
              onSubmitted: (_) => _confirm(),
            ),
            const SizedBox(height: Space.x20),
            FilledButton(
              onPressed: _busy ? null : _confirm,
              child: _busy
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                    )
                  : const Text('Turn on two-factor'),
            ),
          ],
        ),
      ),
    );
  }
}
