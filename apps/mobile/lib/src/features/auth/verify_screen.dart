import 'package:flutter/material.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';

/// Email verification. On success the server issues a session immediately, so a correct code signs the
/// user straight in rather than sending them back to the login screen.
class VerifyScreen extends StatefulWidget {
  const VerifyScreen({super.key, this.email});

  /// Pre-filled after registration; entered by hand when reached from the login screen.
  final String? email;

  @override
  State<VerifyScreen> createState() => _VerifyScreenState();
}

class _VerifyScreenState extends State<VerifyScreen> {
  late final TextEditingController _email;
  final _code = TextEditingController();

  String? _error;
  String? _notice;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _email = TextEditingController(text: widget.email ?? '');
  }

  @override
  void dispose() {
    _email.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<void> _verify() async {
    final email = _email.text.trim();
    final code = _code.text.trim();
    final l10n = L10n.of(context);
    if (email.isEmpty || code.isEmpty) {
      setState(() => _error = l10n.verifyScreenMissingFields);
      return;
    }

    final services = NexoraScope.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });

    try {
      final tokens = await services.auth.verifyEmail(email: email, code: code);
      services.analytics.record('registration_completed', properties: {'method': 'email'});
      await services.session.adoptSession(tokens, newRegistration: true);
      // The root widget swaps to the signed-in shell; nothing more to do here.
    } on ApiException catch (e) {
      setState(() => _error = e.message);
    } catch (_) {
      setState(() => _error = l10n.stateErrorGeneric);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _resend() async {
    final email = _email.text.trim();
    final l10n = L10n.of(context);
    if (email.isEmpty) {
      setState(() => _error = l10n.verifyScreenEmailFirst);
      return;
    }
    final services = NexoraScope.of(context);
    try {
      await services.auth.resendVerification(email);
      setState(() => _notice = l10n.verifyScreenResent);
    } catch (_) {
      setState(() => _notice = l10n.verifyScreenResent);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.verifyScreenTitle)),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(Space.x24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  l10n.verifyScreenIntro,
                  style: TextStyle(color: colors.textMuted),
                ),
                const SizedBox(height: Space.x16),
                if (_error != null)
                  Container(
                    margin: const EdgeInsets.only(bottom: Space.x12),
                    padding:
                        const EdgeInsets.symmetric(horizontal: Space.x12, vertical: Space.x8),
                    decoration: BoxDecoration(
                      color: colors.dangerSubtle,
                      borderRadius: BorderRadius.circular(Radii.md),
                    ),
                    child: Text(_error!, style: TextStyle(color: colors.danger)),
                  ),
                if (_notice != null)
                  Container(
                    margin: const EdgeInsets.only(bottom: Space.x12),
                    padding:
                        const EdgeInsets.symmetric(horizontal: Space.x12, vertical: Space.x8),
                    decoration: BoxDecoration(
                      color: colors.successSubtle,
                      borderRadius: BorderRadius.circular(Radii.md),
                    ),
                    child: Text(_notice!, style: TextStyle(color: colors.success)),
                  ),
                TextField(
                  controller: _email,
                  decoration: InputDecoration(labelText: l10n.registerScreenEmail),
                  keyboardType: TextInputType.emailAddress,
                  autocorrect: false,
                  enabled: !_busy,
                ),
                const SizedBox(height: Space.x12),
                TextField(
                  controller: _code,
                  decoration: InputDecoration(labelText: l10n.authVerificationCode),
                  keyboardType: TextInputType.number,
                  textInputAction: TextInputAction.done,
                  onSubmitted: (_) => _verify(),
                  enabled: !_busy,
                ),
                const SizedBox(height: Space.x20),
                FilledButton(
                  onPressed: _busy ? null : _verify,
                  child: _busy
                      ? const SizedBox(
                          height: 18,
                          width: 18,
                          child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                        )
                      : Text(l10n.verifyScreenSubmit),
                ),
                TextButton(
                  onPressed: _busy ? null : _resend,
                  child: Text(l10n.verifyScreenResend),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
