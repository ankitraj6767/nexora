import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';
import 'forgot_password_screen.dart';

/// Completes a password reset with the emailed code, or — when the server can text — the texted one
/// (`POST /auth/password/reset/phone` with the number, its six-digit code and the new password).
///
/// On success the app returns to **sign-in** rather than adopting a session, and that is deliberate: the
/// server revokes every existing session when a password changes. A reset that left other devices signed
/// in would not be a reset — the whole point is to lock out whoever prompted it.
class ResetPasswordScreen extends StatefulWidget {
  const ResetPasswordScreen({super.key, this.token, this.phone});

  /// From a deep link in the reset email, when the app was opened that way.
  final String? token;

  /// The number a reset code was just texted to, carried from the forgot-password screen. Its presence
  /// opens the phone form.
  final String? phone;

  @override
  State<ResetPasswordScreen> createState() => _ResetPasswordScreenState();
}

class _ResetPasswordScreenState extends State<ResetPasswordScreen> {
  final _formKey = GlobalKey<FormState>();
  late final TextEditingController _token = TextEditingController(text: widget.token ?? '');
  late final TextEditingController _phone = TextEditingController(text: widget.phone ?? '');
  final _code = TextEditingController();
  final _password = TextEditingController();
  final _confirm = TextEditingController();
  late RecoveryChannel _channel =
      (widget.phone?.isNotEmpty ?? false) ? RecoveryChannel.phone : RecoveryChannel.email;
  bool _busy = false;
  bool _obscure = true;
  bool _configRequested = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_configRequested) return;
    _configRequested = true;
    final config = NexoraScope.of(context).config;
    if (!config.isLoaded) {
      config.ensureLoaded().then((_) {
        if (mounted) setState(() {});
      });
    }
  }

  @override
  void dispose() {
    _token.dispose();
    _phone.dispose();
    _code.dispose();
    _password.dispose();
    _confirm.dispose();
    super.dispose();
  }

  bool get _phoneAvailable => NexoraScope.of(context).config.config.capability('phoneSignIn');

  RecoveryChannel get _effectiveChannel => _phoneAvailable ? _channel : RecoveryChannel.email;

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    final channel = _effectiveChannel;
    setState(() => _busy = true);
    try {
      final auth = NexoraScope.of(context).auth;
      if (channel == RecoveryChannel.phone) {
        await auth.resetPasswordByPhone(
          phone: _phone.text.trim(),
          code: _code.text.trim(),
          newPassword: _password.text,
        );
      } else {
        await auth.resetPassword(
          token: _token.text.trim(),
          newPassword: _password.text,
        );
      }
      if (!mounted) return;
      context.go('/login');
      showMessage(context, L10n.of(context).resetPasswordChanged);
    } catch (error) {
      if (!mounted) return;
      setState(() => _busy = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    final channel = _effectiveChannel;
    return Scaffold(
      appBar: AppBar(title: Text(l10n.resetPasswordTitle)),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(Space.x24),
          child: Form(
            key: _formKey,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  l10n.resetPasswordSignOutHeading,
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                const SizedBox(height: Space.x8),
                Text(
                  l10n.resetPasswordSignOutBody,
                  style: TextStyle(color: colors.textMuted, height: 1.45),
                ),
                const SizedBox(height: Space.x24),
                if (_phoneAvailable) ...[
                  RecoveryChannelPicker(
                    selected: channel,
                    enabled: !_busy,
                    onChanged: (value) => setState(() => _channel = value),
                  ),
                  const SizedBox(height: Space.x16),
                ],
                if (channel == RecoveryChannel.phone) ...[
                  TextFormField(
                    key: const ValueKey('reset-phone'),
                    controller: _phone,
                    enabled: !_busy,
                    keyboardType: TextInputType.phone,
                    autofillHints: const [AutofillHints.telephoneNumber],
                    inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9+ \-]'))],
                    decoration: InputDecoration(
                      labelText: l10n.phoneSignInNumberLabel,
                      hintText: '+91 98765 43210',
                    ),
                    validator: (value) => validPhoneNumber(value) ? null : l10n.phoneSignInNumberInvalid,
                  ),
                  const SizedBox(height: Space.x16),
                  TextFormField(
                    key: const ValueKey('reset-sms-code'),
                    controller: _code,
                    enabled: !_busy,
                    keyboardType: TextInputType.number,
                    autofillHints: const [AutofillHints.oneTimeCode],
                    inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                    maxLength: 6,
                    decoration: InputDecoration(labelText: l10n.phoneSignInCodeLabel, counterText: ''),
                    validator: (value) => RegExp(r'^[0-9]{6}$').hasMatch(value?.trim() ?? '')
                        ? null
                        : l10n.phoneSignInCodeInvalid,
                  ),
                ] else
                  TextFormField(
                    key: const ValueKey('reset-email-token'),
                    controller: _token,
                    enabled: !_busy,
                    decoration: InputDecoration(labelText: l10n.resetPasswordCodeLabel),
                    validator: (value) =>
                        (value?.trim().isEmpty ?? true) ? l10n.resetPasswordCodeRequired : null,
                  ),
                const SizedBox(height: Space.x16),
                TextFormField(
                  controller: _password,
                  obscureText: _obscure,
                  enabled: !_busy,
                  autofillHints: const [AutofillHints.newPassword],
                  decoration: InputDecoration(
                    labelText: l10n.resetPasswordTitle,
                    suffixIcon: IconButton(
                      onPressed: () => setState(() => _obscure = !_obscure),
                      icon: Icon(_obscure ? Icons.visibility_outlined : Icons.visibility_off_outlined),
                      tooltip: _obscure ? l10n.resetPasswordShow : l10n.resetPasswordHide,
                    ),
                  ),
                  validator: (value) {
                    final text = value ?? '';
                    // A length floor only. The server applies the real policy, including its own
                    // folding rules and breach checks, and duplicating those here would eventually
                    // disagree with it — refusing a password the server would have accepted.
                    if (text.length < 10) return l10n.resetPasswordTooShort;
                    return null;
                  },
                ),
                const SizedBox(height: Space.x16),
                TextFormField(
                  controller: _confirm,
                  obscureText: _obscure,
                  enabled: !_busy,
                  decoration: InputDecoration(labelText: l10n.resetPasswordConfirmLabel),
                  validator: (value) =>
                      value == _password.text ? null : l10n.resetPasswordMismatch,
                ),
                const SizedBox(height: Space.x24),
                FilledButton(
                  onPressed: _busy ? null : _submit,
                  child: _busy
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                        )
                      : Text(l10n.settingsChangePassword),
                ),
                const SizedBox(height: Space.x8),
                TextButton(
                  onPressed: _busy ? null : () => context.go('/login'),
                  child: Text(l10n.oauthSignupBackToSignIn),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
