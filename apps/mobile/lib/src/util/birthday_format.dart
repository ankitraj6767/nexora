import 'package:intl/intl.dart';

import '../models/profile.dart';

/// A birthday for display in [locale] — "4 July" or "4 July 1990". A year-less birthday is formatted in a leap
/// year so 29 February is representable.
String formatBirthday(ProfileBirthday birthday, String locale) {
  final date = DateTime.utc(birthday.year ?? 2000, birthday.month, birthday.day);
  try {
    return (birthday.year == null ? DateFormat.MMMMd(locale) : DateFormat.yMMMMd(locale)).format(date);
  } catch (_) {
    String pad(int value) => value.toString().padLeft(2, '0');
    return birthday.year == null
        ? '${pad(birthday.month)}-${pad(birthday.day)}'
        : '${birthday.year}-${pad(birthday.month)}-${pad(birthday.day)}';
  }
}
