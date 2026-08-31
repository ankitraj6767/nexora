import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:nexora_mobile/src/theme/theme.dart';
import 'package:nexora_mobile/src/util/format.dart';
import 'package:nexora_mobile/src/widgets/states.dart';

void main() {
  group('format', () {
    test('compactCount abbreviates thousands and millions', () {
      expect(compactCount(0), '0');
      expect(compactCount(999), '999');
      expect(compactCount(1200), '1.2K');
      expect(compactCount(1500000), '1.5M');
      expect(compactCount(null), '—');
      // Negative counts clamp rather than rendering a nonsensical value.
      expect(compactCount(-5), '0');
    });

    test('relativeTime buckets recent times', () {
      final now = DateTime.now();
      expect(relativeTime(now), 'now');
      expect(relativeTime(now.subtract(const Duration(minutes: 5))), '5m');
      expect(relativeTime(now.subtract(const Duration(hours: 3))), '3h');
      expect(relativeTime(null), '');
    });

    test('audienceLabel maps known values and passes through unknown', () {
      expect(audienceLabel('CLOSE_FRIENDS'), 'Close friends');
      expect(audienceLabel('PUBLIC'), 'Public');
      expect(audienceLabel('WHATEVER'), 'WHATEVER');
    });
  });

  testWidgets('EmptyStateView renders its title and message', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: nexoraLightTheme,
        home: const Scaffold(
          body: EmptyStateView(title: 'Nothing here', message: 'Come back later.'),
        ),
      ),
    );

    expect(find.text('Nothing here'), findsOneWidget);
    expect(find.text('Come back later.'), findsOneWidget);
  });
}
