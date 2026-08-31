import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/states.dart';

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
      final requests = await NexoraScope.of(context).account.dataRequests();
      if (!mounted) return;
      setState(() {
        _requests = requests;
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

  Future<void> _request() async {
    setState(() => _requesting = true);
    try {
      await NexoraScope.of(context).account.requestExport();
      await _load();
      if (mounted) {
        showMessage(context, 'Export requested. Come back in a few minutes.');
      }
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _requesting = false);
    }
  }

  Future<void> _download(DataRequest request) async {
    final controller = TextEditingController();
    final password = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Confirm your password'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'This archive contains everything on your account. Enter your password to get a '
              'download link.',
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
            child: Text(L10n.of(context).actionCancel),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(controller.text),
            child: const Text('Get link'),
          ),
        ],
      ),
    );
    controller.dispose();
    if (password == null || password.isEmpty || !mounted) return;

    try {
      final url = await NexoraScope.of(context)
          .account
          .exportDownloadUrl(request.requestId, password: password);
      if (!mounted) return;
      if (url == null) {
        showMessage(context, 'No download link was returned. Try again.', isError: true);
        return;
      }
      // Copied rather than opened. Opening needs a browser launcher, and the link is short-lived and
      // large — pasting it into a browser or a desktop is the realistic way somebody uses a data export.
      await Clipboard.setData(ClipboardData(text: url));
      if (mounted) {
        showMessage(context, 'Download link copied. Paste it into a browser — it expires shortly.');
      }
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final exports = _requests.where((request) => request.kind == 'EXPORT').toList();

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
                          'You can download a copy of your Nexora data: your profile, posts, comments, '
                          'reactions, messages, communities and settings. We build it in the background '
                          'and it takes a few minutes.',
                          style: TextStyle(color: colors.textMuted, fontSize: 13, height: 1.45),
                        ),
                      ),
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: Space.x16),
                        child: FilledButton.icon(
                          onPressed: _requesting ? null : _request,
                          icon: const Icon(Icons.download_outlined, size: 18),
                          label: Text(
                            _requesting ? 'Requesting…' : l10n.settingsExportData,
                          ),
                        ),
                      ),
                      if (exports.isNotEmpty)
                        SettingsSection(
                          title: 'Your requests',
                          footnote: 'A finished archive stays available for a limited time, then is '
                              'deleted.',
                          children: [
                            for (final request in exports)
                              ListTile(
                                leading: Icon(
                                  request.isReady
                                      ? Icons.folder_zip_outlined
                                      : request.status == 'FAILED'
                                          ? Icons.error_outline
                                          : Icons.hourglass_top,
                                  color: request.isReady
                                      ? colors.success
                                      : request.status == 'FAILED'
                                          ? colors.danger
                                          : colors.textMuted,
                                ),
                                title: Text(
                                  _statusLabel(request.status),
                                  style: const TextStyle(fontSize: 14),
                                ),
                                subtitle: Text(
                                  [
                                    if (request.requestedAt != null)
                                      'Requested ${relativeTime(request.requestedAt)}',
                                    if (request.expiresAt != null)
                                      'Available until ${shortDate(request.expiresAt)}',
                                  ].join(' · '),
                                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                                ),
                                trailing: request.isReady
                                    ? TextButton(
                                        onPressed: () => _download(request),
                                        child: const Text('Download'),
                                      )
                                    : null,
                              ),
                          ],
                        ),
                      const SizedBox(height: Space.x32),
                    ],
                  ),
                ),
    );
  }

  static String _statusLabel(String status) => switch (status) {
        'PENDING' => 'Queued',
        'RUNNING' => 'Being prepared',
        'READY' => 'Ready to download',
        'FAILED' => 'Could not be prepared',
        'EXPIRED' => 'Expired',
        _ => status,
      };
}
