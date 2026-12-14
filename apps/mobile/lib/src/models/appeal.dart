/// One of the caller's own appeals — the API's `AppealService.Mine`.
///
/// [status] is `RECEIVED` → `IN_REVIEW` → `DECIDED`; [outcome] is set only once decided, and is one of
/// `UPHELD`, `OVERTURNED`, `MODIFIED` or `INVALID`. Kept as strings rather than enums so a status the
/// server adds later renders as its raw value instead of failing the whole list.
class Appeal {
  const Appeal({
    required this.appealId,
    required this.decisionId,
    required this.status,
    this.outcome,
    this.outcomeNote,
    this.createdAt,
    this.decidedAt,
    this.slaDeadline,
  });

  final String appealId;
  final String decisionId;
  final String status;
  final String? outcome;
  final String? outcomeNote;
  final DateTime? createdAt;
  final DateTime? decidedAt;
  final DateTime? slaDeadline;

  bool get isDecided => status == 'DECIDED';

  /// Whether the decision was reversed or reduced, which is when restrictions lift.
  bool get reversed => outcome == 'OVERTURNED' || outcome == 'MODIFIED';

  factory Appeal.fromJson(Map<String, dynamic> json) => Appeal(
        appealId: json['appealId'] as String? ?? '',
        decisionId: json['decisionId'] as String? ?? '',
        status: json['status'] as String? ?? 'RECEIVED',
        outcome: json['outcome'] as String?,
        outcomeNote: json['outcomeNote'] as String?,
        createdAt: _date(json['createdAt']),
        decidedAt: _date(json['decidedAt']),
        slaDeadline: _date(json['slaDeadline']),
      );
}

/// One verified native first slice. A full slice cannot establish absence of an older appeal.
class OwnAppealHistory {
  const OwnAppealHistory({required this.rows, required this.mayHaveOlder});

  final List<Appeal> rows;
  final bool mayHaveOlder;
}

/// The answer to filing an appeal — the API's `Filed`.
class FiledAppeal {
  const FiledAppeal({required this.appealId, this.slaDeadline});

  final String appealId;

  /// When a reviewer is due to have decided. Shown so "sent" means a deadline exists, not just a toast.
  final DateTime? slaDeadline;

  factory FiledAppeal.fromJson(Map<String, dynamic> json) => FiledAppeal(
        appealId: json['appealId'] as String? ?? '',
        slaDeadline: _date(json['slaDeadline']),
      );
}

/// The optional category for an appeal (`structuredReason`, ≤ 48 chars server-side). The same five the
/// web form offers, so a reviewer's routing does not depend on which client the person used.
const appealReasons = ['MISTAKE', 'CONTEXT', 'TOO_SEVERE', 'ACCOUNT_COMPROMISED', 'OTHER'];

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;
