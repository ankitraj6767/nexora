import 'dart:convert';
import 'dart:typed_data';

import '../models/event.dart';

final _uuid = RegExp(
  r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
  caseSensitive: false,
);
final _instant = RegExp(
  r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$',
);

DateTime? _utcInstant(Object? raw) {
  if (raw is! String || !_instant.hasMatch(raw)) return null;
  final parsed = DateTime.tryParse(raw);
  if (parsed == null ||
      parsed.toIso8601String().substring(0, 19) != raw.substring(0, 19)) {
    return null;
  }
  return parsed;
}

String _compactUtc(DateTime value) {
  final compact = value
      .toUtc()
      .toIso8601String()
      .substring(0, 19)
      .replaceAll('-', '')
      .replaceAll(':', '');
  return '${compact}Z';
}

/// RFC 5545 TEXT: normalize newlines, escape delimiters, and drop control
/// characters or isolated surrogate units. No user data becomes a property.
String _calendarText(String value) {
  final input = value.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  final units = input.codeUnits;
  final result = StringBuffer();
  for (var i = 0; i < units.length; i++) {
    var code = units[i];
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 == units.length ||
          units[i + 1] < 0xdc00 ||
          units[i + 1] > 0xdfff) {
        continue;
      }
      code = 0x10000 + ((code - 0xd800) << 10) + (units[++i] - 0xdc00);
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    final char = String.fromCharCode(code);
    if (char == '\n') {
      result.write(r'\n');
    } else if (char == r'\' || char == ',' || char == ';') {
      result.write(r'\');
      result.write(char);
    } else if (code >= 0x20 && code != 0x7f) {
      result.write(char);
    }
  }
  return result.toString();
}

/// Fold at 75 UTF-8 octets including the continuation space, never inside a
/// code point. The recipient can unfold CRLF + space to recover the TEXT.
String _fold(String line) {
  final result = StringBuffer();
  var bytes = 0;
  for (final rune in line.runes) {
    final char = String.fromCharCode(rune);
    final width = utf8.encode(char).length;
    if (bytes + width > 75) {
      result.write('\r\n ');
      bytes = 1;
    }
    result.write(char);
    bytes += width;
  }
  return result.toString();
}

/// A minimal point-in-time snapshot of an already-authorized public event,
/// not a calendar subscription or invitation. Other EventView fields are
/// deliberately not inputs to the generator.
class PublicEventCalendarSnapshot {
  PublicEventCalendarSnapshot._({
    required this.id,
    required this.title,
    required this.startsAt,
    required this.endsAt,
    required this.bytes,
  });
  final String id, title;
  final DateTime startsAt;
  final DateTime? endsAt;
  final Uint8List bytes;

  static bool canOffer(Event event, DateTime now) =>
      event.visibility == 'PUBLIC' &&
      event.state == 'SCHEDULED' &&
      _uuid.hasMatch(event.id) &&
      event.startsAt.isAfter(now) &&
      (event.endsAt == null ||
          (event.endsAt!.isAfter(event.startsAt) &&
              _compactUtc(event.endsAt!) != _compactUtc(event.startsAt))) &&
      _calendarText(event.title.trim()).isNotEmpty;

  bool matches(Event event, DateTime now) =>
      canOffer(event, now) &&
      id == event.id &&
      title == event.title &&
      startsAt == event.startsAt &&
      endsAt == event.endsAt &&
      startsAt.isAfter(now);

  static PublicEventCalendarSnapshot? checked({
    required Object? id,
    required Object? title,
    required Object? visibility,
    required Object? state,
    required Object? startsAt,
    required Object? endsAt,
    required String productName,
    required DateTime now,
  }) {
    if (visibility != 'PUBLIC' ||
        state != 'SCHEDULED' ||
        id is! String ||
        !_uuid.hasMatch(id) ||
        title is! String ||
        !_instant.hasMatch(now.toUtc().toIso8601String())) {
      return null;
    }
    final start = _utcInstant(startsAt), end = _utcInstant(endsAt);
    if (start == null ||
        !start.isAfter(now) ||
        (endsAt != null &&
            (end == null ||
                !end.isAfter(start) ||
                _compactUtc(end) == _compactUtc(start)))) {
      return null;
    }
    final summary = _calendarText(title.trim());
    final product = _calendarText(productName.trim());
    if (summary.isEmpty || product.isEmpty) return null;
    final lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//$product//Public Event Calendar//EN',
      'CALSCALE:GREGORIAN',
      'BEGIN:VEVENT',
      'UID:${id.toLowerCase()}',
      'DTSTAMP:${_compactUtc(now)}',
      'DTSTART:${_compactUtc(start)}',
      if (end != null) 'DTEND:${_compactUtc(end)}',
      'SUMMARY:$summary',
      'END:VEVENT',
      'END:VCALENDAR',
    ];
    return PublicEventCalendarSnapshot._(
      id: id,
      title: title,
      startsAt: start,
      endsAt: end,
      bytes: Uint8List.fromList(
        utf8.encode("${lines.map(_fold).join('\r\n')}\r\n"),
      ),
    );
  }
}
