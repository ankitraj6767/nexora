import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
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
    ),
  );
}

String? _currentReporter(Services services) {
  if (!services.api.hasSession ||
      !services.session.isValidated ||
      services.session.status != AuthStatus.signedIn) {
    return null;
  }
  return services.session.me?.userId;
}

class _ReportSheet extends StatefulWidget {
  const _ReportSheet({
    required this.targetType,
    required this.targetId,
    required this.reportServices,
    required this.openedReporter,
    required this.openedEpoch,
    this.sourceSurface,
  });

  final String targetType;
  final String targetId;
  final String? sourceSurface;
  final Services reportServices;
  final String? openedReporter;
  final int openedEpoch;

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

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _detail.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loadError = null;
      _reasons = null;
    });
    try {
      final reasons = await NexoraScope.of(context).moderation.reasons();
      if (!mounted) return;
      setState(() => _reasons = reasons);
    } catch (error) {
      if (!mounted) return;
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
      widget.openedReporter != null &&
      identical(widget.reportServices, NexoraScope.of(context)) &&
      _currentReporter(widget.reportServices) == widget.openedReporter &&
      widget.reportServices.api.credentialEpoch == widget.openedEpoch;

  void _showUnconfirmed() {
    _detail.clear();
    setState(() {
      _selected = null;
      _submitting = false;
      // A late or missing acknowledgement is not a reason to file again.
      _unconfirmed = true;
    });
  }

  Future<void> _submit() async {
    final reason = _selected;
    if (reason == null || _submitting || _unconfirmed) return;
    if (!_sameReporter()) {
      _showUnconfirmed();
      return;
    }
    final l10n = L10n.of(context);
    final detail = _detail.text.trim();
    if (_needsDetail && detail.isEmpty) {
      showMessage(context, l10n.reportSheetNeedDetail, isError: true);
      return;
    }

    setState(() => _submitting = true);
    final received = await widget.reportServices.moderation.report(
      targetType: widget.targetType,
      targetId: widget.targetId,
      reason: reason,
      detail: detail,
      sourceSurface: widget.sourceSurface,
    );
    if (!mounted) return;
    if (!received || !_sameReporter()) {
      _showUnconfirmed();
      return;
    }
    if (ModalRoute.of(context)?.isCurrent != true) {
      _showUnconfirmed();
      return;
    }

    // Count only confirmed report acknowledgements for the same current account.
    widget.reportServices.analytics.record(
      'report_submitted',
      properties: {
        'targetType': widget.targetType,
        'reason': reason,
        'alsoBlocked': false,
      },
    );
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
        padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.85),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsetsDirectional.fromSTEB(Space.x20, Space.x20, Space.x20, Space.x8),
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
                    child: Text(l10n.reportSheetUnconfirmed),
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
                          if (_submitting) return;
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
                          padding: const EdgeInsetsDirectional.fromSTEB(Space.x20, Space.x8, Space.x20, 0),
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
                          child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                        )
                      : Text(_unconfirmed ? l10n.actionClose : l10n.reportSheetSubmit),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
