/// The reporter's own bounded history projection, not the associated case.
class OwnReportSummary {
  const OwnReportSummary({
    required this.id,
    required this.reason,
    required this.targetType,
    required this.createdAt,
    required this.withdrawn,
    required this.status,
  });
  final String id;
  final String? reason, targetType, status;
  final DateTime createdAt;
  final bool withdrawn;

  static final _uuid = RegExp(
    r'^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$',
  );
  static const _types = {
    'POST',
    'PROFILE',
    'MESSAGE',
    'COMMENT',
    'STORY',
    'COMMUNITY',
  };
  static const _statuses = {'RECEIVED', 'UNDER_REVIEW', 'REVIEWED'};
  static const _reasons = {
    'CHILD_SAFETY',
    'TERRORISM_OR_VIOLENT_EXTREMISM',
    'NON_CONSENSUAL_INTIMATE_IMAGERY',
    'VIOLENT_THREAT',
    'HUMAN_EXPLOITATION',
    'SELF_HARM_OR_SUICIDE',
    'UNDERAGE_USER',
    'HATE_SPEECH',
    'HARASSMENT_OR_BULLYING',
    'GRAPHIC_VIOLENCE',
    'SEXUAL_SOLICITATION',
    'MALWARE_OR_PHISHING_LINK',
    'SCAM_OR_FRAUD',
    'PRIVACY_VIOLATION',
    'ACCOUNT_COMPROMISED',
    'COORDINATED_INAUTHENTIC_BEHAVIOUR',
    'HARASSMENT_BRIGADING',
    'HARASSMENT_BLOCK_EVASION',
    'LEGAL_REMOVAL_REQUEST',
    'ADULT_SEXUAL_CONTENT',
    'REGULATED_GOODS',
    'IMPERSONATION',
    'ANIMAL_ABUSE',
    'EATING_DISORDER_PROMOTION',
    'MISINFORMATION_HARMFUL',
    'CIVIC_INTEGRITY',
    'PLATFORM_MANIPULATION',
    'INTELLECTUAL_PROPERTY',
    'SPAM',
    'FAKE_ENGAGEMENT',
    'SOMETHING_ELSE',
    'OFF_TOPIC_OR_COMMUNITY_RULE',
  };
  static OwnReportSummary fromExact(Object? raw) {
    if (raw is! Map<String, dynamic> ||
        raw['reportId'] is! String ||
        !_uuid.hasMatch(raw['reportId'] as String) ||
        raw['reason'] is! String ||
        raw['targetType'] is! String ||
        raw['status'] is! String ||
        raw['withdrawn'] is! bool ||
        raw['createdAt'] is! String ||
        !(raw['createdAt'] as String).endsWith('Z')) {
      throw const FormatException('Malformed own report history row');
    }
    final at = DateTime.tryParse(raw['createdAt'] as String);
    if (at == null || !at.isUtc) {
      throw const FormatException('Invalid report history timestamp');
    }
    final reason = raw['reason'] as String,
        type = raw['targetType'] as String,
        status = raw['status'] as String;
    return OwnReportSummary(
      id: raw['reportId'] as String,
      reason: _reasons.contains(reason) ? reason : null,
      targetType: _types.contains(type) ? type : null,
      status: _statuses.contains(status) ? status : null,
      createdAt: at,
      withdrawn: raw['withdrawn'] as bool,
    );
  }
}
