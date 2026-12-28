import 'dart:async';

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
import '../../util/external_links.dart';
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
  bool _requestReview = false;
  String? _confirmedRequestId;
  Route<dynamic>? _dialog;
  NavigatorState? _dialogNavigator;
  int _statusGeneration = 0;
  bool _downloadBusy = false;
  late final Services _services;
  late int _scopeEpoch;
  late int _scopeSession;
  String? _scopeOwner;
  late bool _scopeValidated;
  StreamSubscription<void>? _credentials;

  bool get _ownsScope =>
      _scopeOwner != null &&
      _scopeOwner == _services.session.profileCacheOwner &&
      _services.session.isValidated &&
      _services.session.status == AuthStatus.signedIn &&
      _services.api.hasSession &&
      _scopeSession == _services.api.sessionGeneration &&
      _scopeEpoch == _services.api.credentialEpoch;

  void _syncScope() {
    final owner = _services.session.profileCacheOwner;
    final session = _services.api.sessionGeneration;
    final epoch = _services.api.credentialEpoch;
    final validated =
        _services.session.isValidated &&
        _services.session.status == AuthStatus.signedIn;
    if (!mounted ||
        (_scopeOwner == owner &&
            _scopeSession == session &&
            _scopeEpoch == epoch &&
            _scopeValidated == validated)) {
      return;
    }
    _retireDialog();
    _scopeOwner = owner;
    _scopeSession = session;
    _scopeEpoch = epoch;
    _scopeValidated = validated;
    _statusGeneration++;
    setState(() {
      _requests = const [];
      _error = null;
      _loading = _ownsScope;
      _requesting = false;
      _requestReview = false;
      _confirmedRequestId = null;
      _downloadBusy = false;
    });
    if (_ownsScope) _load();
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scopeOwner = _services.session.profileCacheOwner;
    _scopeSession = _services.api.sessionGeneration;
    _scopeEpoch = _services.api.credentialEpoch;
    _scopeValidated =
        _services.session.isValidated &&
        _services.session.status == AuthStatus.signedIn;
    _services.session.addListener(_syncScope);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _syncScope(),
    );
    _load();
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncScope);
    _credentials?.cancel();
    _retireDialog();
    super.dispose();
  }

  Future<void> _load() async {
    _retireDialog();
    final services = _services;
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
        caller == services.session.profileCacheOwner &&
        _ownsScope;
    setState(() {
      _loading = true;
      _error = null;
      _requests = const [];
    });
    final requests = current()
        ? await services.account.ownExportStatus()
        : null;
    if (!mounted || generation != _statusGeneration) return;
    setState(() {
      _loading = false;
      if (!current() || requests == null) {
        _error = const FormatException();
      } else {
        _requests = requests;
        final confirmed = _confirmedRequestId;
        if (confirmed != null &&
            requests.any((r) => r.requestId == confirmed)) {
          _requestReview = false;
          _confirmedRequestId = null;
        }
      }
    });
  }

  void _retireDialog() {
    final route = _dialog, navigator = _dialogNavigator;
    _dialog = null;
    _dialogNavigator = null;
    if (route == null || navigator == null) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (navigator.mounted && route.isActive) navigator.removeRoute(route);
    });
  }

  Future<T?> _showScopedDialog<T>(
    bool Function() current,
    WidgetBuilder builder,
  ) async {
    if (!current() || _dialog != null) return null;
    final navigator = Navigator.of(context, rootNavigator: true);
    final route = DialogRoute<T>(
      context: context,
      themes: InheritedTheme.capture(from: context, to: navigator.context),
      builder: (ctx) => current() ? builder(ctx) : const SizedBox.shrink(),
    );
    _dialog = route;
    _dialogNavigator = navigator;
    final result = await navigator.push(route);
    if (_dialog == route) {
      _dialog = null;
      _dialogNavigator = null;
    }
    return current() ? result : null;
  }

  Future<void> _request() async {
    if (!_ownsScope ||
        _requesting ||
        _downloadBusy ||
        _loading ||
        _error != null ||
        _requestReview) {
      return;
    }
    final owner = _scopeOwner, session = _scopeSession, epoch = _scopeEpoch;
    bool current() =>
        mounted &&
        _ownsScope &&
        owner == _scopeOwner &&
        session == _scopeSession &&
        epoch == _scopeEpoch;
    final l10n = L10n.of(context);
    setState(() => _requesting = true);
    try {
      final receipt = await _services.account.requestExport();
      if (!current()) return;
      setState(() {
        _requestReview = true;
        _confirmedRequestId = receipt?.requestId;
      });
      // Whether the request is confirmed or not, do not repeat it. A
      // current history read may display a confirmed row but not infer
      // an absent request failed (the history is bounded).
      if (receipt != null) {
        await _load();
        if (mounted && current()) {
          showMessage(
            context,
            receipt.created
                ? l10n.accountDataScreenRequestedMessage
                : l10n.accountDataScreenExistingRequest,
          );
        }
      }
    } finally {
      if (current()) setState(() => _requesting = false);
    }
  }

  /// [part] is null for a single-part export. Confirm the same owner, displayed
  /// history generation and credential before both password exchange and
  /// handing the capability to another app or the explicit clipboard action.
  Future<void> _download(DataRequest request, {int? part}) async {
    if (!_ownsScope ||
        _downloadBusy ||
        _requesting ||
        !_requests.contains(request)) {
      return;
    }
    final owner = _scopeOwner;
    final session = _scopeSession;
    final epoch = _scopeEpoch;
    final generation = _statusGeneration;
    bool current() =>
        mounted &&
        _ownsScope &&
        owner == _scopeOwner &&
        session == _scopeSession &&
        epoch == _scopeEpoch &&
        generation == _statusGeneration;
    final l10n = L10n.of(context);
    setState(() => _downloadBusy = true);
    try {
      final password = await _showScopedDialog<String>(
        current,
        (context) => const _PasswordDialog(),
      );
      if (!mounted || !current() || password == null || password.isEmpty) {
        return;
      }
      final receipt = await _services.account.exportDownload(
        request,
        password: password,
        part: part,
      );
      if (!mounted || !current()) return;
      if (receipt == null || !receipt.isUsableAt(DateTime.now())) {
        showMessage(context, l10n.accountDataScreenNoLink, isError: true);
        return;
      }
      // Keep the bearer capability off the clipboard and screen unless the
      // current owner explicitly chooses an action.
      final action = await _showScopedDialog<String>(
        current,
        (dialogContext) => AlertDialog(
          title: Text(l10n.accountDataScreenLinkReady),
          content: Text(l10n.accountDataScreenLinkSensitive),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(),
              child: Text(l10n.actionCancel),
            ),
            TextButton(
              key: const Key('export-copy-confirmed-link'),
              onPressed: () => Navigator.of(dialogContext).pop('copy'),
              child: Text(l10n.accountDataScreenCopyLink),
            ),
            FilledButton(
              key: const Key('export-open-confirmed-link'),
              onPressed: () => Navigator.of(dialogContext).pop('open'),
              child: Text(l10n.externalLinkOpen),
            ),
          ],
        ),
      );
      if (!mounted || !current() || action == null) return;
      if (!receipt.isUsableAt(DateTime.now())) {
        showMessage(context, l10n.accountDataScreenNoLink, isError: true);
        return;
      }
      if (action == 'open') {
        final opened = await ExternalLinks.openExportArchive(receipt);
        if (mounted && current() && !opened) {
          showMessage(context, l10n.accountDataScreenOpenFailed, isError: true);
        }
      } else if (action == 'copy') {
        await Clipboard.setData(ClipboardData(text: receipt.rawUrl));
        if (mounted && current()) {
          showMessage(context, l10n.accountDataScreenLinkCopied);
        }
      }
    } catch (error) {
      if (mounted && current()) {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (mounted &&
          _ownsScope &&
          owner == _scopeOwner &&
          session == _scopeSession &&
          epoch == _scopeEpoch) {
        setState(() => _downloadBusy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final dateFormat = DateFormat.yMMMd(
      Localizations.localeOf(context).toLanguageTag(),
    );
    final exports = _ownsScope ? _requests : const <DataRequest>[];

    return Scaffold(
      appBar: AppBar(title: Text(l10n.settingsData)),
      body: !_ownsScope
          ? ErrorStateView(error: const FormatException(), onRetry: _load)
          : _loading
          ? const LoadingState()
          : _error != null
          ? _requestReview
                ? EmptyStateView(
                    title: l10n.settingsData,
                    message: _confirmedRequestId == null
                        ? l10n.accountDataScreenRequestUnconfirmed
                        : l10n.accountDataScreenRequestNotListed,
                    action: OutlinedButton(
                      onPressed: _load,
                      child: Text(l10n.accountDataScreenReviewRequests),
                    ),
                  )
                : ErrorStateView(error: _error!, onRetry: _load)
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                children: [
                  Padding(
                    padding: const EdgeInsets.all(Space.x16),
                    child: Text(
                      l10n.accountDataScreenIntro(Brand.name),
                      style: TextStyle(
                        color: colors.textMuted,
                        fontSize: 13,
                        height: 1.45,
                      ),
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: Space.x16),
                    child: FilledButton.icon(
                      onPressed: _requesting || _downloadBusy || _requestReview
                          ? null
                          : _request,
                      icon: const Icon(Icons.download_outlined, size: 18),
                      label: Text(
                        _requesting
                            ? l10n.accountDataScreenRequesting
                            : l10n.settingsExportData,
                      ),
                    ),
                  ),
                  if (_requestReview)
                    Padding(
                      padding: const EdgeInsets.all(Space.x16),
                      child: Column(
                        children: [
                          Text(
                            _confirmedRequestId == null
                                ? l10n.accountDataScreenRequestUnconfirmed
                                : l10n.accountDataScreenRequestNotListed,
                          ),
                          OutlinedButton(
                            onPressed: _requesting || _downloadBusy
                                ? null
                                : _load,
                            child: Text(l10n.accountDataScreenReviewRequests),
                          ),
                        ],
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
                                  l10n.accountDataScreenRequestedAgo(
                                    relativeTime(request.requestedAt),
                                  ),
                                if (request.expiresAt != null)
                                  l10n.accountDataScreenAvailableUntil(
                                    dateFormat.format(
                                      request.expiresAt!.toLocal(),
                                    ),
                                  ),
                              ].join(' · '),
                              style: TextStyle(
                                color: colors.textMuted,
                                fontSize: 12,
                              ),
                            ),
                            trailing:
                                request.isReady &&
                                    request.downloadParts.length == 1
                                ? TextButton(
                                    onPressed: _downloadBusy || _requesting
                                        ? null
                                        : () => _download(request),
                                    child: Text(l10n.accountDataScreenDownload),
                                  )
                                : null,
                          ),
                          // A multi-part archive: one action per part, because each part is its own
                          // password-checked link on the server.
                          if (request.isReady &&
                              request.downloadParts.length > 1)
                            Padding(
                              padding: const EdgeInsetsDirectional.fromSTEB(
                                Space.x16,
                                0,
                                Space.x16,
                                Space.x8,
                              ),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    l10n.accountDataScreenPartsIntro(
                                      request.downloadParts.length,
                                    ),
                                    style: TextStyle(
                                      color: colors.textMuted,
                                      fontSize: 12,
                                    ),
                                  ),
                                  Wrap(
                                    spacing: Space.x8,
                                    children: [
                                      for (final part in request.downloadParts)
                                        OutlinedButton.icon(
                                          key: Key(
                                            'export-part-${request.requestId}-$part',
                                          ),
                                          onPressed:
                                              _downloadBusy || _requesting
                                              ? null
                                              : () => _download(
                                                  request,
                                                  part: part,
                                                ),
                                          icon: const Icon(
                                            Icons.download_outlined,
                                            size: 18,
                                          ),
                                          label: Text(
                                            l10n.accountDataScreenDownloadPart(
                                              part,
                                              request.downloadParts.length,
                                            ),
                                          ),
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
      'COMPLETED' ||
      'PARTIALLY_FULFILLED' => l10n.accountDataScreenStatusUnavailable,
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
