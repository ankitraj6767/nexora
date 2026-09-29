import 'package:flutter/widgets.dart';
import 'package:intl/intl.dart';

import '../l10n/generated/app_localizations.dart';
import '../models/app_config.dart';
import '../theme/brand.dart';

// Localised counterparts of the pure helpers in format.dart. Those stay English and context-free because
// they are unit-tested as plain functions and used where no BuildContext exists; anything a person reads
// on screen goes through these instead.

/// "now", "3m", "5h", "2d", then a locale-formatted short date beyond a week.
String relativeTimeOf(BuildContext context, DateTime? when) {
  if (when == null) return '';
  final l10n = L10n.of(context);
  final diff = DateTime.now().difference(when);
  if (diff.isNegative || diff.inSeconds < 45) return l10n.timeNow;
  if (diff.inMinutes < 60) return l10n.timeMinutes(diff.inMinutes);
  if (diff.inHours < 24) return l10n.timeHours(diff.inHours);
  if (diff.inDays < 7) return l10n.timeDays(diff.inDays);
  return DateFormat.yMMMd(Localizations.localeOf(context).toLanguageTag()).format(when.toLocal());
}

/// A date and time in the reader's locale and the device's zone, e.g. "31 Aug 2026, 8:00 PM".
String dateTimeOf(BuildContext context, DateTime when) =>
    DateFormat.yMMMd(Localizations.localeOf(context).toLanguageTag()).add_jm().format(when.toLocal());

/// A whole number with the reader's locale's grouping and digits, e.g. "12,345", "12,345" or "١٢٬٣٤٥".
String countOf(BuildContext context, int value) =>
    NumberFormat.decimalPattern(Localizations.localeOf(context).toLanguageTag()).format(value);

/// A post audience value as the reader's language names it.
String audienceLabelOf(L10n l10n, String audience) => switch (audience) {
      'PUBLIC' => l10n.audiencePublic,
      'FOLLOWERS' => l10n.audienceFollowers,
      'FRIENDS' => l10n.audienceFriends,
      'CLOSE_FRIENDS' => l10n.audienceCloseFriends,
      'PRIVATE' => l10n.audienceOnlyMe,
      'CUSTOM' => l10n.audienceCustom,
      _ => audience,
    };

/// The audiences a post can be set to, widest first — the order every picker shows them in.
const postAudiences = ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE'];

/// The one-line explanation under each audience in the composer's picker.
String audienceDescriptionOf(L10n l10n, Audience audience) => switch (audience) {
      Audience.public => l10n.audiencePublicBody(Brand.name),
      Audience.followers => l10n.audienceFollowersBody,
      Audience.friends => l10n.audienceFriendsBody,
      Audience.closeFriends => l10n.audienceCloseFriendsBody,
      Audience.private => l10n.audienceOnlyMeBody,
      Audience.custom => l10n.audienceCustomBody,
    };

String replySettingsLabelOf(L10n l10n, ReplySettings value) => switch (value) {
      ReplySettings.everyone => l10n.replySettingsEveryone,
      ReplySettings.followers => l10n.replySettingsFollowers,
      ReplySettings.friends => l10n.replySettingsFriends,
      ReplySettings.mentioned => l10n.replySettingsMentioned,
      ReplySettings.nobody => l10n.replySettingsNobody,
    };
