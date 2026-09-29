import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/models/own_lists.dart';
import 'package:nexora_mobile/src/models/safety.dart';

void main() {
  group('OwnListEntry.fromJson', () {
    test('reads a muted account with scope and expiry', () {
      final entry = OwnListEntry.fromJson({
        'userId': '00000000-0000-0000-0000-000000000001',
        'handle': 'sam',
        'displayName': 'Sam',
        'scope': 'FEED',
        'expiresAt': '2030-01-02T03:04:05Z',
        'since': '2029-12-01T00:00:00.123456Z',
      });
      expect(entry.scope, MuteScope.feed);
      expect(entry.expiresAt, DateTime.utc(2030, 1, 2, 3, 4, 5));
      expect(entry.unavailable, isFalse);
      expect(entry.cursor?.beforeId, '00000000-0000-0000-0000-000000000001');
    });

    test('keeps a row whose name was withheld, and has no scope when not a mute', () {
      final entry = OwnListEntry.fromJson({
        'userId': '00000000-0000-0000-0000-000000000002',
        'handle': null,
        'displayName': null,
        'since': '2029-12-01T00:00:00Z',
      });
      expect(entry.unavailable, isTrue);
      expect(entry.scope, isNull);
      expect(entry.expiresAt, isNull);
    });
  });

  group('OwnListPage.of', () {
    OwnListEntry row(int i) => OwnListEntry(
          userId: 'id-$i',
          handle: 'h$i',
          since: DateTime.utc(2030, 1, 1).subtract(Duration(minutes: i)),
        );

    test('a full page continues from its last row', () {
      final page = OwnListPage.of([for (var i = 0; i < 3; i++) row(i)], 3);
      expect(page.next?.beforeId, 'id-2');
      expect(page.next?.before, DateTime.utc(2030, 1, 1).subtract(const Duration(minutes: 2)));
    });

    test('a short page is the last, because the server never drops rows from these lists', () {
      expect(OwnListPage.of([row(0), row(1)], 3).next, isNull);
    });

    test('an empty page is the end', () {
      expect(OwnListPage.of(const [], 3).next, isNull);
    });
  });
}
