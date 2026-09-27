import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';

/// Account creation. On success the API returns a uniform pending acknowledgement (identical whether
/// the address was free or taken), and the flow moves to email verification with the address carried
/// forward so the user does not retype it.
class RegisterScreen extends StatefulWidget {
  const RegisterScreen({super.key});

  @override
  State<RegisterScreen> createState() => _RegisterScreenState();
}

class _RegisterScreenState extends State<RegisterScreen> {
  final _handle = TextEditingController();
  final _displayName = TextEditingController();
  final _email = TextEditingController();
  final _password = TextEditingController();
  DateTime? _birthDate;

  String? _error;
  bool _busy = false;

  @override
  void dispose() {
    _handle.dispose();
    _displayName.dispose();
    _email.dispose();
    _password.dispose();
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
    final handle = _handle.text.trim().toLowerCase();
    final displayName = _displayName.text.trim();
    final email = _email.text.trim();
    final password = _password.text;
    final birthDate = _birthDate;
    final l10n = L10n.of(context);

    if (handle.isEmpty || displayName.isEmpty || email.isEmpty || password.isEmpty) {
      setState(() => _error = l10n.registerScreenFillAll);
      return;
    }
    if (birthDate == null) {
      setState(() => _error = l10n.registerScreenBirthDateRequired);
      return;
    }

    final services = NexoraScope.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });

    try {
      await services.auth.register(
        handle: handle,
        displayName: displayName,
        email: email,
        password: password,
        birthDate: birthDate,
      );
      if (!mounted) return;
      // `go` rather than `push`: the register screen must not stay on the stack behind verification,
      // or the back gesture returns to a filled-in form for an account that already exists.
      context.go('/verify?email=${Uri.encodeQueryComponent(email)}');
    } on ApiException catch (e) {
      setState(() => _error = e.message);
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
    return Scaffold(
      appBar: AppBar(title: Text(l10n.authCreateAccount)),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(Space.x24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (_error != null)
                  Container(
                    margin: const EdgeInsets.only(bottom: Space.x16),
                    padding:
                        const EdgeInsets.symmetric(horizontal: Space.x12, vertical: Space.x8),
                    decoration: BoxDecoration(
                      color: colors.dangerSubtle,
                      borderRadius: BorderRadius.circular(Radii.md),
                    ),
                    child: Text(_error!, style: TextStyle(color: colors.danger)),
                  ),
                TextField(
                  controller: _displayName,
                  decoration: InputDecoration(labelText: l10n.registerScreenName),
                  textInputAction: TextInputAction.next,
                  enabled: !_busy,
                ),
                const SizedBox(height: Space.x12),
                TextField(
                  controller: _handle,
                  decoration: InputDecoration(
                    labelText: l10n.registerScreenUsername,
                    prefixText: '@',
                    helperText: l10n.registerScreenUsernameHelper,
                  ),
                  autocorrect: false,
                  textInputAction: TextInputAction.next,
                  enabled: !_busy,
                ),
                const SizedBox(height: Space.x12),
                TextField(
                  controller: _email,
                  decoration: InputDecoration(labelText: l10n.registerScreenEmail),
                  keyboardType: TextInputType.emailAddress,
                  autocorrect: false,
                  textInputAction: TextInputAction.next,
                  enabled: !_busy,
                ),
                const SizedBox(height: Space.x12),
                TextField(
                  controller: _password,
                  decoration: InputDecoration(labelText: l10n.authPassword),
                  obscureText: true,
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
                      style: TextStyle(
                        color: _birthDate == null ? colors.textSubtle : colors.text,
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: Space.x24),
                FilledButton(
                  onPressed: _busy ? null : _submit,
                  child: _busy
                      ? const SizedBox(
                          height: 18,
                          width: 18,
                          child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                        )
                      : Text(l10n.authCreateAccount),
                ),
                const SizedBox(height: Space.x12),
                Text(
                  l10n.registerScreenAgeNote,
                  style: TextStyle(color: colors.textSubtle, fontSize: 12),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
