import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
import '../../services/account_service.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// The report flow.
///
/// Returns true only after the current reporter receives a verified acknowledgement. Callers may
/// use it for their existing local UI behavior, not as a moderation decision.
///
/// The reason list comes from the server (`GET /reports/reasons`) rather than being hardcoded, so the
/// form and the policy cannot disagree. A hardcoded list either offers a reason the server rejects or
/// omits one it acts on.
Future<bool?> showReportSheet(
  BuildContext context, {
  required String targetType,
  required String targetId,
  String? sourceSurface,
  bool Function()? targetScopeCurrent,
  ValueListenable<bool>? targetScopeRetired,
  Future<bool> Function()? targetPreflight,
}) {
  final services = NexoraScope.of(context);
  final openedReporter = _currentReporter(services);
  final openedEpoch = services.api.credentialEpoch;
  return showModalBottomSheet<bool>(
    context: context,
    isScrollControlled: true,
    builder: (context) => _ReportSheet(
      targetType: targetType,
      targetId: targetId,
      sourceSurface: sourceSurface,
      reportServices: services,
      openedReporter: openedReporter,
      openedEpoch: openedEpoch,
      targetScopeCurrent: targetScopeCurrent,
      targetScopeRetired: targetScopeRetired,
      targetPreflight: targetPreflight,
    ),
  );
}

String? _currentReporter(Services services) {
  if (!services.api.hasSession ||
      !services.session.isValidated ||
      services.session.status != AuthStatus.signedIn) {
    return null;
  }
  final owner = services.session.profileCacheOwner;
  return owner == services.session.me?.userId ? owner : null;
}

class _ReportSheet extends StatefulWidget {
  const _ReportSheet({
    required this.targetType,
    required this.targetId,
    required this.reportServices,
    required this.openedReporter,
    required this.openedEpoch,
    this.sourceSurface,
    this.targetScopeCurrent,
    this.targetScopeRetired,
    this.targetPreflight,
  });

  final String targetType;
  final String targetId;
  final String? sourceSurface;
  final Services reportServices;
  final String? openedReporter;
  final int openedEpoch;
  final bool Function()? targetScopeCurrent;
  final ValueListenable<bool>? targetScopeRetired;
  final Future<bool> Function()? targetPreflight;

  @override
  State<_ReportSheet> createState() => _ReportSheetState();
}

class _ReportSheetState extends State<_ReportSheet> {
  final _detail = TextEditingController();

  List<ReportReason>? _reasons;
  Object? _loadError;
  String? _selected;
  bool _submitting = false;
  bool _unconfirmed = false;
  bool _duplicate = false, _notAvailable = false, _dispatchStarted = false;
  bool _retired = false;
  bool _retiredBeforeSubmit = false;
  int _readSequence = 0;
  StreamSubscription<void>? _credentials;

  void _scopeChanged() {
    if (!mounted || _retired || _sameReporter()) return;
    _notAvailable =
        !_dispatchStarted &&
        widget.targetScopeRetired?.value == true &&
        _currentReporter(widget.reportServices) == widget.openedReporter &&
        widget.reportServices.api.credentialEpoch == widget.openedEpoch;
    _retired = true;
    _retiredBeforeSubmit = !_dispatchStarted && !_unconfirmed;
    ++_readSequence;
    _showUnconfirmed();
  }

  @override
  void initState() {
    super.initState();
    widget.reportServices.session.addListener(_scopeChanged);
    widget.targetScopeRetired?.addListener(_scopeChanged);
    _credentials = widget.reportServices.api.credentialEpochChanges.listen(
      (_) => _scopeChanged(),
    );
    if (_sameReporter()) {
      _load();
    } else {
      _scopeChanged();
    }
  }

  @override
  void dispose() {
    _retired = true;
    ++_readSequence;
    widget.reportServices.session.removeListener(_scopeChanged);
    widget.targetScopeRetired?.removeListener(_scopeChanged);
    _credentials?.cancel();
    _detail.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    if (_retired || !_sameReporter()) {
      _scopeChanged();
      return;
    }
    final sequence = ++_readSequence;
    setState(() {
      _loadError = null;
      _reasons = null;
    });
    try {
      final reasons = await widget.reportServices.moderation.reasons();
      if (!mounted || _retired || sequence != _readSequence) return;
      if (!_sameReporter()) {
        _scopeChanged();
        return;
      }
      setState(() => _reasons = reasons);
    } catch (error) {
      if (!mounted || _retired || sequence != _readSequence) return;
      if (!_sameReporter()) {
        _scopeChanged();
        return;
      }
      setState(() => _loadError = error);
    }
  }

  bool get _needsDetail {
    final selected = _selected;
    if (selected == null) return false;
    final reason = _reasons?.firstWhere(
      (candidate) => candidate.reason == selected,
      orElse: () => const ReportReason(reason: '', isCatchAll: false),
    );
    return reason?.isCatchAll ?? false;
  }

  bool _sameReporter() =>
      !_retired &&
      (widget.targetScopeCurrent?.call() ?? true) &&
      !(widget.targetScopeRetired?.value ?? false) &&
      widget.openedReporter != null &&
      identical(widget.reportServices, NexoraScope.of(context)) &&
      _currentReporter(widget.reportServices) == widget.openedReporter &&
      widget.reportServices.api.credentialEpoch == widget.openedEpoch;

  void _showUnconfirmed() {
    _detail.clear();
    setState(() {
      _selected = null;
      _reasons = null;
      _loadError = null;
      _submitting = false;
      // A late or missing acknowledgement is not a reason to file again.
      _unconfirmed = true;
    });
  }

  Future<void> _submit() async {
    final reason = _selected;
    if (reason == null || _submitting || _unconfirmed) return;
    if (!_sameReporter()) {
      _scopeChanged();
      return;
    }
    final l10n = L10n.of(context);
    final detail = _detail.text.trim();
    if (_needsDetail && detail.isEmpty) {
      showMessage(context, l10n.reportSheetNeedDetail, isError: true);
      return;
    }

    setState(() => _submitting = true);
    if (widget.targetPreflight != null) {
      bool allowed = false;
      try {
        allowed = await widget.targetPreflight!();
      } catch (_) {}
      if (!mounted || _retired) return;
      if (!_sameReporter()) {
        _scopeChanged();
        return;
      }
      if (!allowed) {
        _notAvailable = true;
        _showUnconfirmed();
        return;
      }
    }
    _dispatchStarted = true;
    final received = await widget.reportServices.moderation.reportIntake(
      targetType: widget.targetType,
      targetId: widget.targetId,
      reason: reason,
      detail: detail,
      sourceSurface: widget.sourceSurface,
    );
    if (!mounted || _retired) return;
    if (!_sameReporter()) {
      _scopeChanged();
      return;
    }
    if (received != ReportIntake.confirmed) {
      _duplicate = received == ReportIntake.alreadyReported;
      _showUnconfirmed();
      return;
    }
    if (ModalRoute.of(context)?.isCurrent != true) {
      _showUnconfirmed();
      return;
    }

    // Count only confirmed report acknowledgements for the same current account.
    if (widget.targetType != 'COMMUNITY') {
      widget.reportServices.analytics.record(
        'report_submitted',
        properties: {
          // The verified SHORT_VIDEO alias is canonicalized to POST by the server.
          // Preserve the existing canonical analytics category rather than inventing a subtype.
          'targetType': widget.targetType == 'SHORT_VIDEO'
              ? 'POST'
              : widget.targetType,
          'reason': reason,
          'alsoBlocked': false,
        },
      );
    }
    showMessage(context, l10n.reportSubmitted);
    Navigator.of(context).pop(true);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final reasons = _reasons;

    return SafeArea(
      child: Padding(
        padding: EdgeInsets.only(
          bottom: MediaQuery.of(context).viewInsets.bottom,
        ),
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxHeight: MediaQuery.of(context).size.height * 0.85,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsetsDirectional.fromSTEB(
                  Space.x20,
                  Space.x20,
                  Space.x20,
                  Space.x8,
                ),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        l10n.reportTitle,
                        style: Theme.of(context).textTheme.titleMedium,
                      ),
                    ),
                    IconButton(
                      onPressed: () => Navigator.of(context).pop(),
                      icon: const Icon(Icons.close),
                      iconSize: 20,
                    ),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: Space.x20),
                child: Text(
                  l10n.reportWhy,
                  style: TextStyle(color: colors.textMuted, fontSize: 13),
                ),
              ),
              const SizedBox(height: Space.x8),
              if (_unconfirmed)
                Padding(
                  padding: const EdgeInsets.all(Space.x20),
                  child: Semantics(
                    liveRegion: true,
                    child: Text(
                      _notAvailable
                          ? l10n.communityReportTargetUnavailable
                          : _retiredBeforeSubmit
                          ? l10n.deleteAccountScreenSessionChanged
                          : _duplicate
                          ? l10n.communityReportAlreadyReported
                          : l10n.reportSheetUnconfirmed,
                    ),
                  ),
                )
              else if (_loadError != null)
                Padding(
                  padding: const EdgeInsets.all(Space.x20),
                  child: ErrorStateView(error: _loadError!, onRetry: _load),
                )
              else if (reasons == null)
                const Padding(
                  padding: EdgeInsets.all(Space.x32),
                  child: Center(child: CircularProgressIndicator()),
                )
              else
                Flexible(
                  child: ListView(
                    shrinkWrap: true,
                    children: [
                      RadioGroup<String>(
                        groupValue: _selected,
                        onChanged: (value) {
                          if (_submitting || _retired || !_sameReporter()) {
                            return;
                          }
                          setState(() => _selected = value);
                        },
                        child: Column(
                          children: [
                            for (final reason in reasons)
                              RadioListTile<String>(
                                value: reason.reason,
                                title: Text(reason.label),
                                dense: true,
                              ),
                          ],
                        ),
                      ),
                      if (_needsDetail)
                        Padding(
                          padding: const EdgeInsetsDirectional.fromSTEB(
                            Space.x20,
                            Space.x8,
                            Space.x20,
                            0,
                          ),
                          child: TextField(
                            controller: _detail,
                            maxLines: 3,
                            maxLength: 1000,
                            enabled: !_submitting,
                            decoration: InputDecoration(
                              labelText: l10n.reportSheetWhatHappened,
                              hintText: l10n.reportDetail,
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              Padding(
                padding: const EdgeInsets.all(Space.x20),
                child: FilledButton(
                  onPressed: _unconfirmed
                      ? () => Navigator.of(context).pop()
                      : (_selected == null || _submitting ? null : _submit),
                  child: _submitting
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: Colors.white,
                          ),
                        )
                      : Text(
                          _unconfirmed
                              ? l10n.actionClose
                              : l10n.reportSheetSubmit,
                        ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
