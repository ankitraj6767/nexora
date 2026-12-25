import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/auth.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../theme/brand.dart';

/// Finishes an account that began with Google or Apple.
///
/// The provider has already vouched for the email address, so there is no verification code and no
/// password. What is left is what only the person can supply: a username, the name to show, and a date
/// of birth for the age gate — which runs server-side here exactly as for a password signup.
///
/// The ticket is single-use and short-lived. It arrives as the route's `extra` rather than in the URL, so
/// it never lands in a deep link or the navigation history.
class OAuthSignupScreen extends StatefulWidget {
  const OAuthSignupScreen({super.key, required this.signup});

  final OAuthSignup? signup;

  @override
  State<OAuthSignupScreen> createState() => _OAuthSignupScreenState();
}

class _OAuthSignupScreenState extends State<OAuthSignupScreen> {
  final _handle = TextEditingController();
  late final _displayName = TextEditingController(text: widget.signup?.suggestedName ?? '');
  DateTime? _birthDate;
  String? _error;
  String? _handleError;
  bool _busy = false;

  static final _handlePattern = RegExp(r'^[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]$');

  @override
  void dispose() {
    _handle.dispose();
    _displayName.dispose();
    super.dispose();
  }

  Future<void> _pickBirthDate() async {
    final now = DateTime.now();
    final picked = await showDatePicker(
      context: context,
      initialDate: DateTime(now.year - 18, now.month, now.day),
      firstDate: DateTime(1905),
      lastDate: now,
      helpText: L10n.of(context).registerScreenBirthDateHelp,
    );
    if (picked != null) setState(() => _birthDate = picked);
  }

  Future<void> _submit() async {
    final signup = widget.signup;
    if (signup == null) return;
    final handle = _handle.text.trim().toLowerCase();
    final displayName = _displayName.text.trim();
    final birthDate = _birthDate;
    final l10n = L10n.of(context);

    setState(() {
      _error = null;
      _handleError = _handlePattern.hasMatch(handle)
          ? null
          : l10n.oauthSignupHandleInvalid;
    });
    if (_handleError != null) return;
    if (displayName.isEmpty) {
      setState(() => _error = l10n.oauthSignupNameRequired);
      return;
    }
    if (birthDate == null) {
      setState(() => _error = l10n.registerScreenBirthDateRequired);
      return;
    }

    final services = NexoraScope.of(context);
    final locale = Localizations.localeOf(context);
    setState(() => _busy = true);
    try {
      final result = await services.auth.completeOAuthSignup(
        ticket: signup.ticket,
        handle: handle,
        displayName: displayName,
        birthDate: birthDate,
        locale: locale.countryCode == null
            ? locale.languageCode
            : '${locale.languageCode}-${locale.countryCode}',
      );
      final tokens = result.tokens;
      if (tokens == null) {
        setState(() => _error = l10n.oauthSignupCreatedSignIn);
        return;
      }
      // The provider is not carried into this screen, so the method is left out rather than guessed.
      services.analytics.record('registration_completed');
      // The router swaps to the signed-in shell, as after email verification.
      await services.session.adoptSession(tokens, newRegistration: true);
    } on ApiException catch (e) {
      setState(() {
        _handleError = e.fieldMessage('handle');
        _error = _handleError == null ? (e.fieldMessage('birthDate') ?? e.message) : null;
      });
    } catch (_) {
      setState(() => _error = l10n.stateErrorGeneric);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    final signup = widget.signup;

    if (signup == null || signup.ticket.isEmpty) {
      // Reached without a ticket — a restored route after the app was killed. The ticket is gone with it.
      return Scaffold(
        appBar: AppBar(title: Text(l10n.authCreateAccount)),
        body: Padding(
          padding: const EdgeInsets.all(Space.x24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(l10n.oauthSignupExpired),
              const SizedBox(height: Space.x16),
              FilledButton(onPressed: () => context.go('/login'), child: Text(l10n.oauthSignupBackToSignIn)),
            ],
          ),
        ),
      );
    }

    return Scaffold(
      appBar: AppBar(title: Text(l10n.authCreateAccount)),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(Space.x24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (signup.email != null)
                Text(
                  l10n.oauthSignupCreatingFor(signup.email!, Brand.name),
                  style: TextStyle(color: colors.textMuted),
                ),
              const SizedBox(height: Space.x16),
              if (_error != null)
                Container(
                  margin: const EdgeInsets.only(bottom: Space.x16),
                  padding: const EdgeInsets.symmetric(horizontal: Space.x12, vertical: Space.x8),
                  decoration: BoxDecoration(
                    color: colors.dangerSubtle,
                    borderRadius: BorderRadius.circular(Radii.md),
                  ),
                  child: Semantics(
                    liveRegion: true,
                    child: Text(_error!, style: TextStyle(color: colors.danger)),
                  ),
                ),
              TextField(
                controller: _displayName,
                decoration: InputDecoration(labelText: l10n.registerScreenName),
                maxLength: 50,
                textInputAction: TextInputAction.next,
                enabled: !_busy,
              ),
              const SizedBox(height: Space.x8),
              TextField(
                controller: _handle,
                decoration: InputDecoration(
                  labelText: l10n.registerScreenUsername,
                  prefixText: '@',
                  helperText: l10n.registerScreenUsernameHelper,
                  errorText: _handleError,
                ),
                autocorrect: false,
                textInputAction: TextInputAction.next,
                enabled: !_busy,
              ),
              const SizedBox(height: Space.x12),
              InkWell(
                onTap: _busy ? null : _pickBirthDate,
                borderRadius: BorderRadius.circular(Radii.md),
                child: InputDecorator(
                  decoration: InputDecoration(labelText: l10n.registerScreenBirthDate),
                  child: Text(
                    _birthDate == null
                        ? l10n.registerScreenTapToChoose
                        : '${_birthDate!.day}/${_birthDate!.month}/${_birthDate!.year}',
                    style: TextStyle(color: _birthDate == null ? colors.textSubtle : colors.text),
                  ),
                ),
              ),
              const SizedBox(height: Space.x24),
              FilledButton(
                onPressed: _busy ? null : _submit,
                child: Text(_busy ? l10n.oauthSignupCreating : l10n.authCreateAccount),
              ),
              const SizedBox(height: Space.x12),
              Text(
                l10n.oauthSignupAgeNote(Brand.name),
                style: TextStyle(color: colors.textSubtle, fontSize: 12),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
