import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/settings/security_screen.dart';

import 'support/harness.dart';

Future<void> _open(WidgetTester tester, TestHarness h) async {
  h.backend
    ..on('GET', '/api/v1/auth/mfa', (_) => <String, Object>{})
    ..on('GET', '/api/v1/auth/signins', (_) => <Object>[]);
  await h.boot();
  await pumpScreen(tester, h, const SecurityScreen());
  await tester.pumpAndSettle();
  expect(tester.takeException(), isNull);
}

void _hasOwnSurface(WidgetTester tester, Finder title) {
  final tile = find.ancestor(of: title, matching: find.byType(ListTile));
  expect(tile, findsOneWidget);
  final ancestor = tester
      .element(tile)
      .findAncestorWidgetOfExactType<Material>();
  expect(ancestor?.type, MaterialType.transparency);
}

void _noWrite(TestHarness h) {
  expect(
    h.backend.requests.where((request) => request.method != 'GET'),
    isEmpty,
  );
}

void main() {
  testWidgets(
    'the existing Change Password action still opens and dismisses normally',
    (tester) async {
      final h = TestHarness();
      await _open(tester, h);
      final words = await english();
      final control = find.text(words.settingsChangePassword);
      _hasOwnSurface(tester, control);
      await tester.tap(control);
      await tester.pumpAndSettle();
      expect(find.byType(BottomSheet), findsOneWidget);
      expect(find.text(words.securityScreenCurrentPassword), findsOneWidget);
      _noWrite(h);

      // Ordinary dismissal on the modal barrier, without entering or submitting anything.
      await tester.tapAt(const Offset(16, 16));
      await tester.pumpAndSettle();
      expect(find.byType(BottomSheet), findsNothing);
      expect(tester.takeException(), isNull);
      _noWrite(h);
    },
  );

  testWidgets(
    'the existing Devices action still navigates to the same settings route',
    (tester) async {
      final h = TestHarness();
      await _open(tester, h);
      final words = await english();
      final control = find.text(words.settingsSessions);
      final scrollable = find.byWidgetPredicate(
        (widget) =>
            widget is Scrollable && widget.axisDirection == AxisDirection.down,
      );
      final position = tester.state<ScrollableState>(scrollable).position;
      for (var n = 0; n < 12 && control.hitTestable().evaluate().isEmpty; n++) {
        position.jumpTo(position.pixels + 180);
        await tester.pumpAndSettle();
      }
      await tester.ensureVisible(control);
      await tester.pumpAndSettle();
      _hasOwnSurface(tester, control);
      await tester.tap(control);
      await tester.pumpAndSettle();
      expect(find.text('route:/settings/sessions'), findsOneWidget);
      expect(tester.takeException(), isNull);
      _noWrite(h);
    },
  );
}
