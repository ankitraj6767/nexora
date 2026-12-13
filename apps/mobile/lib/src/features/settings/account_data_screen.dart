import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/states.dart';
import '../../theme/brand.dart';

/// Data export.
///
/// The archive is produced asynchronously by a worker, so this screen is a request-and-poll surface rather
/// than a download button — and it says so, because a button that appears to do nothing for two minutes is
/// indistinguishable from a broken one.
///
/// Downloading is **password-gated even though the caller is already signed in**. The archive is the single
/// most sensitive artefact the product can produce — everything about the account in one file — and a live
/// session on an unlocked phone should not be enough to walk away with it.
class AccountDataScreen extends StatefulWidget {
  const AccountDataScreen({super.key});

  @override
  State<AccountDataScreen> createState() => _AccountDataScreenState();
}

class _AccountDataScreenState extends State<AccountDataScreen> {
  List<DataRequest> _requests = const [];
  Object? _error;
  bool _loading = true;
  bool _requesting = false;
  int _statusGeneration = 0;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final services = NexoraScope.of(context);
    final epoch = services.api.credentialEpoch;
    final caller = services.session.me?.userId;
    final generation = ++_statusGeneration;
    bool current() =>
        mounted &&
        identical(NexoraScope.of(context), services) &&
        services.api.hasSession &&
        services.api.credentialEpoch == epoch &&
        services.session.status == AuthStatus.signedIn &&
        services.session.isValidated &&
        caller != null &&
        caller == services.session.me?.userId;
    setState(() {
      _loading = true;
      _error = null;
      _requests = const [];
    });
    final requests = current() ? await services.account.ownExportStatus() : null;
    if (!mounted || generation != _statusGeneration) return;
    setState(() {
      _loading = false;
      if (!current() || requests == null) {
        _error = const FormatException();
      } else {
        _requests = requests;
      }
    });
  }

  Future<void> _request() async {
    final l10n = L10n.of(context);
    setState(() => _requesting = true);
    try {
      await NexoraScope.of(context).account.requestExport();
      await _load();
      if (mounted) {
        showMessage(context, l10n.accountDataScreenRequestedMessage);
      }
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _requesting = false);
    }
  }

  /// [part] is null for a single-part export, so the request stays exactly what it was before parts.
  Future<void> _download(DataRequest request, {int? part}) async {
    final l10n = L10n.of(context);
    final password = await showDialog<String>(
      context: context,
      builder: (context) => const _PasswordDialog(),
    );
    if (password == null || password.isEmpty || !mounted) return;

    try {
      final url = await NexoraScope.of(context)
          .account
          .exportDownloadUrl(request.requestId, password: password, part: part);
      if (!mounted) return;
      if (url == null) {
        showMessage(context, l10n.accountDataScreenNoLink, isError: true);
        return;
      }
      // Copied rather than opened. Opening needs a browser launcher, and the link is short-lived and
      // large — pasting it into a browser or a desktop is the realistic way somebody uses a data export.
      await Clipboard.setData(ClipboardData(text: url));
      if (mounted) {
        showMessage(context, l10n.accountDataScreenLinkCopied);
      }
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final dateFormat = DateFormat.yMMMd(Localizations.localeOf(context).toLanguageTag());
    final exports = _requests;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.settingsData)),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : RefreshIndicator(
                  onRefresh: _load,
                  child: ListView(
                    children: [
                      Padding(
                        padding: const EdgeInsets.all(Space.x16),
                        child: Text(
                          l10n.accountDataScreenIntro(Brand.name),
                          style: TextStyle(color: colors.textMuted, fontSize: 13, height: 1.45),
                        ),
                      ),
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: Space.x16),
                        child: FilledButton.icon(
                          onPressed: _requesting ? null : _request,
                          icon: const Icon(Icons.download_outlined, size: 18),
                          label: Text(
                            _requesting ? l10n.accountDataScreenRequesting : l10n.settingsExportData,
                          ),
                        ),
                      ),
                      if (exports.isNotEmpty)
                        SettingsSection(
                          title: l10n.accountDataScreenYourRequests,
                          footnote: l10n.accountDataScreenRequestsFootnote,
                          children: [
                            for (final request in exports) ...[
                              ListTile(
                                leading: Icon(
                                  request.isReady
                                      ? Icons.folder_zip_outlined
                                      : _failed(request)
                                          ? Icons.error_outline
                                          : Icons.hourglass_top,
                                  color: request.isReady
                                      ? colors.success
                                      : _failed(request)
                                          ? colors.danger
                                          : colors.textMuted,
                                ),
                                title: Text(
                                  _statusLabel(l10n, request),
                                  style: const TextStyle(fontSize: 14),
                                ),
                                subtitle: Text(
                                  [
                                    if (request.requestedAt != null)
                                      l10n.accountDataScreenRequestedAgo(relativeTime(request.requestedAt)),
                                    if (request.expiresAt != null)
                                      l10n.accountDataScreenAvailableUntil(
                                        dateFormat.format(request.expiresAt!.toLocal()),
                                      ),
                                  ].join(' · '),
                                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                                ),
                                trailing: request.isReady && request.downloadParts.length == 1
                                    ? TextButton(
                                        onPressed: () => _download(request),
                                        child: Text(l10n.accountDataScreenDownload),
                                      )
                                    : null,
                              ),
                              // A multi-part archive: one action per part, because each part is its own
                              // password-checked link on the server.
                              if (request.isReady && request.downloadParts.length > 1)
                                Padding(
                                  padding: const EdgeInsetsDirectional.fromSTEB(
                                      Space.x16, 0, Space.x16, Space.x8),
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        l10n.accountDataScreenPartsIntro(request.downloadParts.length),
                                        style: TextStyle(color: colors.textMuted, fontSize: 12),
                                      ),
                                      Wrap(
                                        spacing: Space.x8,
                                        children: [
                                          for (final part in request.downloadParts)
                                            OutlinedButton.icon(
                                              key: Key('export-part-${request.requestId}-$part'),
                                              onPressed: () => _download(request, part: part),
                                              icon: const Icon(Icons.download_outlined, size: 18),
                                              label: Text(l10n.accountDataScreenDownloadPart(
                                                  part, request.downloadParts.length)),
                                            ),
                                        ],
                                      ),
                                    ],
                                  ),
                                ),
                            ],
                          ],
                        ),
                      const SizedBox(height: Space.x32),
                    ],
                  ),
                ),
    );
  }

  static bool _failed(DataRequest request) =>
      request.status == 'FAILED' || request.status == 'REJECTED';

  static String _statusLabel(L10n l10n, DataRequest request) {
    if (request.isReady) return l10n.accountDataScreenStatusReady;
    return switch (request.status) {
      'RECEIVED' || 'VERIFIED' => l10n.accountDataScreenStatusQueued,
      'IN_PROGRESS' => l10n.accountDataScreenStatusRunning,
      // A status read cannot establish why an archive cannot be downloaded.
      'COMPLETED' || 'PARTIALLY_FULFILLED' => l10n.accountDataScreenStatusUnavailable,
      'REJECTED' => l10n.accountDataScreenStatusFailed,
      'CANCELLED' => l10n.accountDataScreenStatusCancelled,
      _ => l10n.accountDataScreenStatusUnavailable,
    };
  }
}

/// Owns its controller so it is disposed with the dialog, not while the dialog is still animating out.
class _PasswordDialog extends StatefulWidget {
  const _PasswordDialog();

  @override
  State<_PasswordDialog> createState() => _PasswordDialogState();
}

class _PasswordDialogState extends State<_PasswordDialog> {
  final _controller = TextEditingController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    return AlertDialog(
      title: Text(l10n.accountDataScreenConfirmPassword),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            l10n.accountDataScreenPasswordBody,
            style: const TextStyle(fontSize: 13, height: 1.4),
          ),
          const SizedBox(height: Space.x12),
          TextField(
            controller: _controller,
            obscureText: true,
            autofocus: true,
            decoration: InputDecoration(labelText: l10n.authPassword),
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(l10n.actionCancel),
        ),
        TextButton(
          onPressed: () => Navigator.of(context).pop(_controller.text),
          child: Text(l10n.accountDataScreenGetLink),
        ),
      ],
    );
  }
}
