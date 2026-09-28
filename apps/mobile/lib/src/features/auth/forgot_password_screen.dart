import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// Which channel a reset code goes to. Phone is offered only where the server can text.
enum RecoveryChannel { email, phone }

/// Starts a password reset, by email or — when the server's `phoneSignIn` capability is on — by text.
///
/// The confirmation is **identical whether or not the address or number has an account**, and the screen
/// commits to that by showing the same success panel in both cases. Anything else — a "no such account"
/// error, a different delay — turns this form into an account-enumeration oracle, which is the exact reason
/// the server answers uniformly.
class ForgotPasswordScreen extends StatefulWidget {
  const ForgotPasswordScreen({super.key});

  @override
  State<ForgotPasswordScreen> createState() => _ForgotPasswordScreenState();
}

class _ForgotPasswordScreenState extends State<ForgotPasswordScreen> {
  final _email = TextEditingController();
  final _phone = TextEditingController();
  final _formKey = GlobalKey<FormState>();
  RecoveryChannel _channel = RecoveryChannel.email;
  bool _busy = false;
  bool _sent = false;
  bool _configRequested = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_configRequested) return;
    _configRequested = true;
    // The phone option depends on a server capability the start-up load may not have fetched yet.
    final config = NexoraScope.of(context).config;
    if (!config.isLoaded) {
      config.ensureLoaded().then((_) {
        if (mounted) setState(() {});
      });
    }
  }

  @override
  void dispose() {
    _email.dispose();
    _phone.dispose();
    super.dispose();
  }

  bool get _phoneAvailable => NexoraScope.of(context).config.config.capability('phoneSignIn');

  RecoveryChannel get _effectiveChannel => _phoneAvailable ? _channel : RecoveryChannel.email;

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    final channel = _effectiveChannel;
    final locale = Localizations.localeOf(context);
    setState(() => _busy = true);
    try {
      final auth = NexoraScope.of(context).auth;
      if (channel == RecoveryChannel.phone) {
        await auth.forgotPasswordByPhone(
          _phone.text.trim(),
          locale: locale.countryCode == null
              ? locale.languageCode
              : '${locale.languageCode}-${locale.countryCode}',
        );
      } else {
        await auth.forgotPassword(_email.text.trim());
      }
      if (!mounted) return;
      setState(() {
        _sent = true;
        _busy = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _busy = false);
      // A genuine transport failure is still worth reporting — the user needs to know the request did
      // not leave the device. That is distinguishable from a rejected address without leaking anything.
      showMessage(context, describeError(error), isError: true);
    }
  }

  void _haveCode() {
    if (_effectiveChannel == RecoveryChannel.phone) {
      // The number goes along so the code screen does not ask for it again. The query, not `extra`, so it
      // survives a process restart while the person waits for the text.
      context.go('/reset-password?phone=${Uri.encodeQueryComponent(_phone.text.trim())}');
    } else {
      context.go('/reset-password');
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final channel = _effectiveChannel;
    final byPhone = channel == RecoveryChannel.phone;
    return Scaffold(
      appBar: AppBar(title: Text(l10n.authForgotPassword)),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(Space.x24),
          child: _sent
              ? Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    const SizedBox(height: Space.x32),
                    Icon(byPhone ? Icons.sms_outlined : Icons.mark_email_read_outlined,
                        size: 44, color: colors.accent),
                    const SizedBox(height: Space.x20),
                    Text(
                      byPhone ? l10n.forgotPasswordPhoneSentTitle : l10n.authVerifyTitle,
                      textAlign: TextAlign.center,
                      style: Theme.of(context).textTheme.titleLarge,
                    ),
                    const SizedBox(height: Space.x8),
                    Text(
                      byPhone ? l10n.forgotPasswordPhoneSent : l10n.authResetSent,
                      textAlign: TextAlign.center,
                      style: TextStyle(color: colors.textMuted, height: 1.45),
                    ),
                    const SizedBox(height: Space.x24),
                    FilledButton(
                      onPressed: _haveCode,
                      child: Text(l10n.forgotPasswordHaveCode),
                    ),
                    const SizedBox(height: Space.x8),
                    TextButton(
                      onPressed: () => context.go('/login'),
                      child: Text(l10n.authSignIn),
                    ),
                  ],
                )
              : Form(
                  key: _formKey,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      const SizedBox(height: Space.x16),
                      Text(
                        l10n.forgotPasswordHeading,
                        style: Theme.of(context).textTheme.titleLarge,
                      ),
                      const SizedBox(height: Space.x8),
                      Text(
                        byPhone ? l10n.forgotPasswordPhoneIntro : l10n.forgotPasswordIntro,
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
                      if (byPhone)
                        TextFormField(
                          key: const ValueKey('forgot-phone'),
                          controller: _phone,
                          keyboardType: TextInputType.phone,
                          autofillHints: const [AutofillHints.telephoneNumber],
                          inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9+ \-]'))],
                          enabled: !_busy,
                          decoration: InputDecoration(
                            labelText: l10n.phoneSignInNumberLabel,
                            hintText: '+91 98765 43210',
                          ),
                          validator: (value) => validPhoneNumber(value) ? null : l10n.phoneSignInNumberInvalid,
                        )
                      else
                        TextFormField(
                          key: const ValueKey('forgot-email'),
                          controller: _email,
                          keyboardType: TextInputType.emailAddress,
                          autofillHints: const [AutofillHints.email],
                          enabled: !_busy,
                          decoration: InputDecoration(labelText: l10n.registerScreenEmail),
                          validator: (value) {
                            final text = value?.trim() ?? '';
                            if (text.isEmpty) return l10n.forgotPasswordEmailRequired;
                            if (!text.contains('@')) return l10n.forgotPasswordEmailInvalid;
                            return null;
                          },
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
                            : Text(l10n.forgotPasswordSubmit),
                      ),
                    ],
                  ),
                ),
        ),
      ),
    );
  }
}

/// The same loose check the phone sign-in screen makes: a `+`, then enough digits to be an international
/// number. The server does the real parsing and refuses prefixes it does not serve.
bool validPhoneNumber(String? value) {
  final text = value?.trim() ?? '';
  return text.startsWith('+') && text.replaceAll(RegExp(r'[^0-9]'), '').length >= 8;
}

/// Email or phone, for the two recovery screens.
class RecoveryChannelPicker extends StatelessWidget {
  const RecoveryChannelPicker({
    super.key,
    required this.selected,
    required this.onChanged,
    this.enabled = true,
  });

  final RecoveryChannel selected;
  final ValueChanged<RecoveryChannel> onChanged;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    return SegmentedButton<RecoveryChannel>(
      segments: [
        ButtonSegment(
          value: RecoveryChannel.email,
          icon: const Icon(Icons.mail_outline),
          label: Text(l10n.authChannelEmail),
        ),
        ButtonSegment(
          value: RecoveryChannel.phone,
          icon: const Icon(Icons.sms_outlined),
          label: Text(l10n.authChannelPhone),
        ),
      ],
      selected: {selected},
      onSelectionChanged: enabled ? (selection) => onChanged(selection.first) : null,
    );
  }
}
