import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// The report flow.
///
/// Returns true when a report was actually filed, so the caller can remove the content from view — which
/// is what somebody who just reported something expects to happen, and is the difference between the
/// action feeling like a control and feeling like a form submission.
///
/// The reason list comes from the server (`GET /reports/reasons`) rather than being hardcoded, so the
/// form and the policy cannot disagree. A hardcoded list either offers a reason the server rejects or
/// omits one it acts on.
Future<bool?> showReportSheet(
  BuildContext context, {
  required String targetType,
  required String targetId,
  String? subjectName,
  String? sourceSurface,
  bool offerBlock = true,
}) {
  return showModalBottomSheet<bool>(
    context: context,
    isScrollControlled: true,
    builder: (context) => _ReportSheet(
      targetType: targetType,
      targetId: targetId,
      subjectName: subjectName,
      sourceSurface: sourceSurface,
      offerBlock: offerBlock,
    ),
  );
}

class _ReportSheet extends StatefulWidget {
  const _ReportSheet({
    required this.targetType,
    required this.targetId,
    this.subjectName,
    this.sourceSurface,
    required this.offerBlock,
  });

  final String targetType;
  final String targetId;
  final String? subjectName;
  final String? sourceSurface;
  final bool offerBlock;

  @override
  State<_ReportSheet> createState() => _ReportSheetState();
}

class _ReportSheetState extends State<_ReportSheet> {
  final _detail = TextEditingController();

  List<ReportReason>? _reasons;
  Object? _loadError;
  String? _selected;
  bool _alsoBlock = false;
  bool _submitting = false;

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

  Future<void> _submit() async {
    final reason = _selected;
    if (reason == null) return;
    final l10n = L10n.of(context);
    if (_needsDetail && _detail.text.trim().isEmpty) {
      showMessage(context, l10n.reportSheetNeedDetail, isError: true);
      return;
    }

    setState(() => _submitting = true);
    try {
      final services = NexoraScope.of(context);
      await services.moderation.report(
        targetType: widget.targetType,
        targetId: widget.targetId,
        reason: reason,
        detail: _detail.text.trim(),
        sourceSurface: widget.sourceSurface,
        alsoBlock: _alsoBlock,
      );
      // `report_submitted` is the registry's name (strictly necessary: the report rate is a counter-metric).
      services.analytics.record('report_submitted', properties: {
        'targetType': widget.targetType,
        'reason': reason,
        'alsoBlocked': _alsoBlock,
      });
      if (!mounted) return;
      Navigator.of(context).pop(true);
      showMessage(context, l10n.reportSubmitted);
    } catch (error) {
      if (!mounted) return;
      setState(() => _submitting = false);
      showMessage(context, describeError(error), isError: true);
    }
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
              if (_loadError != null)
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
                      if (widget.offerBlock && widget.targetType != 'COMMENT')
                        SwitchListTile(
                          value: _alsoBlock,
                          onChanged: _submitting
                              ? null
                              : (value) => setState(() => _alsoBlock = value),
                          title: Text(
                            widget.subjectName == null
                                ? l10n.reportAlsoBlock
                                : l10n.reportSheetAlsoBlockName(widget.subjectName!),
                          ),
                          subtitle: Text(l10n.reportSheetBlockExplainer),
                          dense: true,
                        ),
                    ],
                  ),
                ),
              Padding(
                padding: const EdgeInsets.all(Space.x20),
                child: FilledButton(
                  onPressed: _selected == null || _submitting ? null : _submit,
                  child: _submitting
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                        )
                      : Text(l10n.reportSheetSubmit),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
