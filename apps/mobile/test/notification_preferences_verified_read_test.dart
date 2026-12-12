import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/models/settings.dart';

Map<String, dynamic> category() => {
  'category': 'COMMENT',
  'inApp': false,
  'push': false,
  'email': true,
};

Map<String, dynamic> wire() => {
  'categories': [category()],
  'previewMode': 'GENERIC',
  'pushAvailable': false,
  'emailAvailable': true,
  'customised': false,
};

NotificationPreferences read(
  Object? value, {
  String? contentType = 'application/json; charset=UTF-8',
  bool ranged = false,
}) => NotificationPreferences.fromSettingsRead(
  value,
  contentType: contentType,
  hasContentRange: ranged,
);

void main() {
  test('preserves explicit flags and backend default and nullable shapes', () {
    final result = read(wire());
    final row = result.categories.single;
    expect(row.category, 'COMMENT');
    expect(row.inApp, isFalse);
    expect(row.email, isTrue);
    expect(result.pushAvailable, isFalse);
    expect(result.emailAvailable, isTrue);
    expect(result.customised, isFalse);
    expect(result.previewMode, 'GENERIC');
    expect(result.hasQuietHours, isFalse);

    for (final preview in ['FULL', 'SENDER_ONLY', 'GENERIC']) {
      expect(
        read({
          ...wire(),
          'previewMode': preview,
          'quietHoursStart': null,
          'quietHoursEnd': null,
        }).previewMode,
        preview,
      );
    }
    expect(
      read({
        ...wire(),
        'quietHoursStart': 22,
        'quietHoursEnd': 7,
      }).hasQuietHours,
      isTrue,
    );
    expect(
      read({
        ...wire(),
        'quietHoursStart': 0,
        'quietHoursEnd': 23,
      }).hasQuietHours,
      isTrue,
    );
    expect(
      read({...wire(), 'quietHoursStart': 9, 'quietHoursEnd': 9}).hasQuietHours,
      isTrue,
    );
  });

  test('cannot infer an in-app opt-in or show a partial settings row', () {
    for (final flag in ['inApp', 'push', 'email']) {
      final missingFlag = category()..remove(flag);
      expect(
        () => read({
          ...wire(),
          'categories': [missingFlag],
        }),
        throwsFormatException,
      );
    }
    for (final bad in [
      <dynamic>[],
      [category(), 'broken'],
      [category(), category()],
      [
        {...category(), 'category': 'comment'},
      ],
      [
        {...category(), 'category': 'SECURITY_ALERT'},
      ],
      [
        {...category(), 'category': 'ENFORCEMENT_NOTICE'},
      ],
      [
        {...category(), 'push': 'true'},
      ],
    ]) {
      expect(() => read({...wire(), 'categories': bad}), throwsFormatException);
    }
    expect(() => read(null), throwsFormatException);
    expect(() => read({}), throwsFormatException);
    expect(
      () => read(wire(), contentType: 'application/json, text/plain'),
      throwsFormatException,
    );
    expect(() => read(wire(), contentType: null), throwsFormatException);
    expect(() => read(wire(), ranged: true), throwsFormatException);
  });

  test(
    'requires explicit availability and canonical preview and quiet hours',
    () {
      for (final field in [
        'pushAvailable',
        'emailAvailable',
        'customised',
        'previewMode',
      ]) {
        final incomplete = wire()..remove(field);
        expect(() => read(incomplete), throwsFormatException);
      }
      for (final fields in [
        {'previewMode': 'HIDDEN'},
        {'quietHoursStart': 1},
        {'quietHoursEnd': 1},
        {'quietHoursStart': -1, 'quietHoursEnd': 1},
        {'quietHoursStart': 1, 'quietHoursEnd': 24},
        {'quietHoursStart': 1.0, 'quietHoursEnd': 1},
      ]) {
        expect(() => read({...wire(), ...fields}), throwsFormatException);
      }
    },
  );
}
