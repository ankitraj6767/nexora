import 'dart:async';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/own_report_summary.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

typedef _HistoryScope = ({String actor, int epoch, int session});

/// Own submitted report metadata only. Review status is not an enforcement result.
class ReportHistoryScreen extends StatefulWidget {
  const ReportHistoryScreen({super.key});
  @override
  State<ReportHistoryScreen> createState() => _ReportHistoryScreenState();
}

class _ReportHistoryScreenState extends State<ReportHistoryScreen> {
  late final Services _services;
  StreamSubscription<void>? _changes;
  _HistoryScope? _scope;
  List<OwnReportSummary>? _reports;
  Object? _error;
  bool _loading = false;
  int _generation = 0;

  _HistoryScope? _readScope() {
    final actor = _services.session.profileCacheOwner;
    if (actor == null ||
        !_services.session.isValidated ||
        _services.session.status != AuthStatus.signedIn ||
        !_services.api.hasSession) {
      return null;
    }
    return (
      actor: actor,
      epoch: _services.api.credentialEpoch,
      session: _services.api.sessionGeneration,
    );
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scope = _readScope();
    _services.session.addListener(_syncScope);
    _changes = _services.api.credentialEpochChanges.listen((_) => _syncScope());
    if (_scope != null) _load();
  }

  void _syncScope() {
    if (!mounted) return;
    final scope = _readScope();
    if (_scope == scope) return;
    setState(() {
      _scope = scope;
      _generation++;
      _reports = null;
      _error = null;
      _loading = false;
    });
    if (scope != null) _load();
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncScope);
    _changes?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    final scope = _scope;
    if (scope == null || scope != _readScope()) return;
    final generation = ++_generation;
    bool current() =>
        mounted &&
        scope == _scope &&
        scope == _readScope() &&
        generation == _generation;
    setState(() {
      _loading = true;
      _error = null;
      _reports = null;
    });
    try {
      final reports = await _services.moderation.myReports();
      if (current()) {
        setState(() {
          _reports = reports;
          _loading = false;
        });
      }
    } catch (error) {
      if (current()) {
        setState(() {
          _error = error;
          _loading = false;
        });
      }
    }
  }

  String _type(OwnReportSummary row, L10n l) => switch (row.targetType) {
    'POST' => l.reportHistoryPost,
    'PROFILE' => l.reportHistoryProfile,
    'MESSAGE' => l.reportHistoryMessage,
    'COMMENT' => l.reportHistoryComment,
    'STORY' => l.reportHistoryStory,
    'COMMUNITY' => l.reportHistoryCommunity,
    _ => l.reportHistoryUnknownType,
  };

  String _status(OwnReportSummary row, L10n l) => switch (row.status) {
    'RECEIVED' => l.reportHistoryReceived,
    'UNDER_REVIEW' => l.reportHistoryReview,
    'REVIEWED' => l.reportHistoryReviewed,
    _ => l.reportHistoryUnknownStatus,
  };

  @override
  Widget build(BuildContext context) {
    final l = L10n.of(context);
    final scope = _scope;
    final rows = scope != null && scope == _readScope() ? _reports : null;
    return Scaffold(
      appBar: AppBar(
        title: Text(l.reportHistoryTitle),
        actions: [
          IconButton(
            tooltip: l.actionRetry,
            icon: const Icon(Icons.refresh),
            onPressed: scope != null && !_loading ? _load : null,
          ),
        ],
      ),
      body: scope == null || scope != _readScope()
          ? Center(child: Text(l.reportHistoryUnavailable))
          : _loading
          ? const Center(child: CircularProgressIndicator())
          : _error != null
          ? ErrorStateView(
              error: StateError('Report history unavailable'),
              onRetry: _load,
            )
          : rows == null
          ? Center(child: Text(l.reportHistoryUnavailable))
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.all(Space.x16),
                children: [
                  Text(
                    l.reportHistoryBounded,
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                  if (rows.isEmpty)
                    EmptyStateView(
                      title: l.reportHistoryEmpty,
                      message: l.reportHistoryBounded,
                      icon: Icons.flag_outlined,
                    ),
                  for (final row in rows)
                    Card(
                      key: ValueKey(row.id),
                      child: ListTile(
                        title: Text(
                          row.reason == null
                              ? l.reportHistoryUnknownReason
                              : ReportReason(
                                  reason: row.reason!,
                                  isCatchAll: false,
                                ).label,
                        ),
                        subtitle: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(_type(row, l)),
                            Text(
                              DateFormat.yMMMd(
                                l.localeName,
                              ).add_jm().format(row.createdAt.toLocal()),
                            ),
                            Text(_status(row, l)),
                            if (row.withdrawn) Text(l.reportHistoryWithdrawn),
                          ],
                        ),
                      ),
                    ),
                ],
              ),
            ),
    );
  }
}
