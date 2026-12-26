import '../../l10n/generated/app_localizations.dart';

/// Localized closed public quarantine reason. Unknown values are never rendered verbatim.
String communityQuarantineReasonLabel(
  L10n l10n,
  String reason,
) => switch (reason) {
  'CHILD_SAFETY' => l10n.communityQuarantineReasonChildSafety,
  'TERRORISM_OR_VIOLENT_EXTREMISM' =>
    l10n.communityQuarantineReasonViolentExtremism,
  'NON_CONSENSUAL_INTIMATE_IMAGERY' =>
    l10n.communityQuarantineReasonIntimateImagery,
  'VIOLENT_THREAT' => l10n.communityQuarantineReasonViolentThreat,
  'HUMAN_EXPLOITATION' => l10n.communityQuarantineReasonHumanExploitation,
  'SELF_HARM_OR_SUICIDE' => l10n.communityQuarantineReasonSelfHarm,
  'UNDERAGE_USER' => l10n.communityQuarantineReasonUnderage,
  'HATE_SPEECH' => l10n.communityQuarantineReasonHateSpeech,
  'HARASSMENT_OR_BULLYING' => l10n.communityQuarantineReasonHarassment,
  'GRAPHIC_VIOLENCE' => l10n.communityQuarantineReasonGraphicViolence,
  'SEXUAL_SOLICITATION' => l10n.communityQuarantineReasonSexualSolicitation,
  'MALWARE_OR_PHISHING_LINK' => l10n.communityQuarantineReasonMalwarePhishing,
  'SCAM_OR_FRAUD' => l10n.communityQuarantineReasonFraud,
  'PRIVACY_VIOLATION' => l10n.communityQuarantineReasonPrivacy,
  'ACCOUNT_COMPROMISED' => l10n.communityQuarantineReasonAccountCompromised,
  'COORDINATED_INAUTHENTIC_BEHAVIOUR' =>
    l10n.communityQuarantineReasonInauthentic,
  'HARASSMENT_BRIGADING' => l10n.communityQuarantineReasonBrigading,
  'HARASSMENT_BLOCK_EVASION' => l10n.communityQuarantineReasonBlockEvasion,
  'LEGAL_REMOVAL_REQUEST' => l10n.communityQuarantineReasonLegalRemoval,
  'ADULT_SEXUAL_CONTENT' => l10n.communityQuarantineReasonAdultContent,
  'REGULATED_GOODS' => l10n.communityQuarantineReasonRegulatedGoods,
  'IMPERSONATION' => l10n.communityQuarantineReasonImpersonation,
  'ANIMAL_ABUSE' => l10n.communityQuarantineReasonAnimalAbuse,
  'EATING_DISORDER_PROMOTION' => l10n.communityQuarantineReasonEatingDisorder,
  'MISINFORMATION_HARMFUL' =>
    l10n.communityQuarantineReasonHarmfulMisinformation,
  'CIVIC_INTEGRITY' => l10n.communityQuarantineReasonCivicIntegrity,
  'PLATFORM_MANIPULATION' => l10n.communityQuarantineReasonPlatformManipulation,
  'INTELLECTUAL_PROPERTY' => l10n.communityQuarantineReasonIntellectualProperty,
  'SPAM' => l10n.communityQuarantineReasonSpam,
  'FAKE_ENGAGEMENT' => l10n.communityQuarantineReasonFakeEngagement,
  'SOMETHING_ELSE' => l10n.communityQuarantineReasonOther,
  'OFF_TOPIC_OR_COMMUNITY_RULE' => l10n.communityQuarantineReasonCommunityRule,
  _ => l10n.communityQuarantineNoticeUnavailable,
};
