import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/auth.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';
import '../../widgets/step_up.dart';

/// Settings → Account: how the account is reached and signed into, its data, and leaving.
///
/// Mirrors the web's `settings/account` (export, deactivate, delete) and brings the email change from the
/// web's security page, which mobile had no way to do. The phone number is shown here and managed on
/// Security, where its sheet already lives; deactivation and deletion stay on their own confirmation screen
/// (`/settings/delete`) so the password check and the consequences are read in one place.
class AccountScreen extends StatefulWidget {
  const AccountScreen({super.key});

  @override
  State<AccountScreen> createState() => _AccountScreenState();
}

class _AccountScreenState extends State<AccountScreen> {
  PhoneStatus? _phone;
  bool _phoneLoaded = false;

  @override
  void initState() {
    super.initState();
    _loadPhone();
  }

  Future<void> _loadPhone() async {
    try {
      final phone = await NexoraScope.of(context).account.phoneStatus();
      if (mounted) setState(() => _phone = phone);
    } catch (_) {
      // The row still leads to Security, which loads it again and shows its own error.
    } finally {
      if (mounted) setState(() => _phoneLoaded = true);
    }
  }

  Future<void> _changeEmail() async {
    final l10n = L10n.of(context);
    final ended = await showModalBottomSheet<int>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (context) => const EmailChangeSheet(),
    );
    if (ended != null && mounted) showMessage(context, l10n.accountEmailChanged(ended));
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final phone = _phone;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.accountScreenTitle)),
      body: ListView(
        children: [
          SettingsSection(
            title: l10n.accountSignInDetails,
            children: [
              ListTile(
                key: const Key('account-email'),
                onTap: _changeEmail,
                leading: const Icon(Icons.mail_outline),
                title: Text(l10n.accountEmail),
                subtitle: Text(l10n.accountEmailSubtitle,
                    style: TextStyle(color: colors.textMuted, fontSize: 12)),
                trailing: const Icon(Icons.chevron_right),
              ),
              ListTile(
                key: const Key('account-phone'),
                onTap: () => context.push('/settings/security'),
                leading: const Icon(Icons.phone_iphone),
                title: Text(l10n.accountPhone),
                subtitle: Text(
                  !_phoneLoaded
                      ? l10n.accountPhoneLoading
                      : phone == null
                          ? l10n.accountPhoneManage
                          : phone.hasNumber
                              ? phone.number!
                              : l10n.securityScreenNoNumber,
                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                ),
                trailing: const Icon(Icons.chevron_right),
              ),
              ListTile(
                onTap: () => context.push('/settings/security'),
                leading: const Icon(Icons.security),
                title: Text(l10n.settingsSecurity),
                subtitle: Text(l10n.settingsHubSecuritySubtitle,
                    style: TextStyle(color: colors.textMuted, fontSize: 12)),
                trailing: const Icon(Icons.chevron_right),
              ),
            ],
          ),
          SettingsSection(
            title: l10n.settingsData,
            children: [
              ListTile(
                onTap: () => context.push('/settings/data'),
                leading: const Icon(Icons.download_outlined),
                title: Text(l10n.accountDownloadData),
                subtitle: Text(l10n.settingsHubDataSubtitle,
                    style: TextStyle(color: colors.textMuted, fontSize: 12)),
                trailing: const Icon(Icons.chevron_right),
              ),
            ],
          ),
          SettingsSection(
            title: l10n.accountLeaving,
            children: [
              ListTile(
                key: const Key('account-deactivate-delete'),
                onTap: () => context.push('/settings/delete'),
                leading: Icon(Icons.no_accounts_outlined, color: colors.danger),
                title: Text(l10n.settingsHubDeactivateOrDelete, style: TextStyle(color: colors.danger)),
                subtitle: Text(l10n.accountLeavingSubtitle,
                    style: TextStyle(color: colors.textMuted, fontSize: 12)),
                trailing: const Icon(Icons.chevron_right),
              ),
            ],
          ),
          const SizedBox(height: Space.x32),
        ],
      ),
    );
  }
}

/// Changes the account's email: the new address, then the code sent to it.
///
/// Both calls are step-up gated (15 minutes) and handled with [withStepUp]. The request's answer is the
/// same whether or not the address is available — that is the server's enumeration guard — so the sheet
/// always moves on to the code and shows the server's own notice. Pops the number of other sessions that
/// were signed out, once the change is confirmed.
class EmailChangeSheet extends StatefulWidget {
  const EmailChangeSheet({super.key});

  @override
  State<EmailChangeSheet> createState() => _EmailChangeSheetState();
}

class _EmailChangeSheetState extends State<EmailChangeSheet> {
  final _email = TextEditingController();
  final _code = TextEditingController();
  String? _changeId;
  String? _notice;
  String? _error;
  bool _busy = false;

  @override
  void dispose() {
    _email.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<void> _request() async {
    final l10n = L10n.of(context);
    final email = _email.text.trim();
    if (!email.contains('@') || email.length > 320) {
      setState(() => _error = l10n.accountEmailInvalid);
      return;
    }
    await _guard(() async {
      final requested =
          await withStepUp(context, () => NexoraScope.of(context).account.requestEmailChange(email));
      if (requested == null || !mounted) return;
      setState(() {
        _changeId = requested.changeId;
        _notice = requested.notice;
      });
    });
  }

  Future<void> _confirm() async {
    final l10n = L10n.of(context);
    final changeId = _changeId;
    final code = _code.text.trim();
    if (changeId == null) return;
    if (code.length < 4) {
      setState(() => _error = l10n.accountEmailCodeRequired);
      return;
    }
    await _guard(() async {
      final ended = await withStepUp(
        context,
        () => NexoraScope.of(context)
            .account
            .confirmEmailChange(changeId: changeId, newEmail: _email.text.trim(), code: code),
      );
      if (ended != null && mounted) Navigator.of(context).pop(ended);
    });
  }

  Future<void> _guard(Future<void> Function() action) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.fieldMessage('newEmail') ?? e.fieldMessage('code') ?? e.message);
    } catch (error) {
      if (mounted) setState(() => _error = describeError(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final codeStep = _changeId != null;
    return Padding(
      padding: EdgeInsetsDirectional.only(
        start: Space.x16,
        end: Space.x16,
        bottom: MediaQuery.of(context).viewInsets.bottom + Space.x16,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(l10n.accountEmailChangeTitle, style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: Space.x8),
          Text(l10n.accountEmailChangeBody, style: TextStyle(color: colors.textMuted, fontSize: 13)),
          const SizedBox(height: Space.x12),
          TextField(
            key: const Key('account-email-new'),
            controller: _email,
            enabled: !_busy && !codeStep,
            keyboardType: TextInputType.emailAddress,
            autocorrect: false,
            autofillHints: const [AutofillHints.email],
            maxLength: 320,
            decoration: InputDecoration(labelText: l10n.accountEmailNew, counterText: ''),
          ),
          if (codeStep) ...[
            if (_notice != null)
              Padding(
                padding: const EdgeInsetsDirectional.only(top: Space.x8),
                child: Text(_notice!, style: TextStyle(color: colors.textMuted, fontSize: 13)),
              ),
            const SizedBox(height: Space.x8),
            TextField(
              key: const Key('account-email-code'),
              controller: _code,
              enabled: !_busy,
              autofocus: true,
              keyboardType: TextInputType.number,
              autofillHints: const [AutofillHints.oneTimeCode],
              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              maxLength: 12,
              decoration: InputDecoration(labelText: l10n.accountEmailCode, counterText: ''),
            ),
          ],
          if (_error != null) ...[
            const SizedBox(height: Space.x8),
            Semantics(
              liveRegion: true,
              child: Text(_error!, style: TextStyle(color: colors.danger, fontSize: 13)),
            ),
          ],
          const SizedBox(height: Space.x12),
          FilledButton(
            key: const Key('account-email-submit'),
            onPressed: _busy ? null : (codeStep ? _confirm : _request),
            child: Text(_busy
                ? l10n.securityScreenWorking
                : codeStep
                    ? l10n.actionConfirm
                    : l10n.securityScreenSendCode),
          ),
          const SizedBox(height: Space.x4),
          Text(l10n.accountEmailSignsOut, style: TextStyle(color: colors.textSubtle, fontSize: 12)),
        ],
      ),
    );
  }
}
