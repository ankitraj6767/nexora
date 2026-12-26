import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/saved_screen.dart';

import 'support/harness.dart';

const _collections = '/api/v1/bookmarks/collections';
const _rename = '/api/v1/bookmarks/collections/rename';

Map<String, Object> _row(String label, int count) => {
  'name': label,
  'count': count,
  'isDefault': false,
};

Future<void> _submit(WidgetTester tester, TestHarness harness) async {
  addTearDown(harness.services.dispose);
  harness.backend.on(
    'GET',
    '/api/v1/bookmarks',
    (_) => FakeBackend.json({'items': [], 'nextCursor': null,'totalCount':null}),
  );
  await harness.boot();
  await pumpScreen(tester, harness, const SavedScreen());
  await tester.pumpAndSettle();
  await tester.tap(find.text('Source (2)'));
  await tester.pumpAndSettle();
  final words = await english();
  await tester.tap(find.byTooltip(words.savedRenameCollection));
  await tester.pumpAndSettle();
  await tester.enterText(find.byType(TextField), 'Destination');
  await tester.tap(find.text(words.actionSave));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('closing the rename dialog by cancel has no mutation', (
    tester,
  ) async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    h.backend.on(
      'GET',
      _collections,
      (_) => FakeBackend.json([_row('Source', 2)]),
    );
    h.backend.on(
      'GET',
      '/api/v1/bookmarks',
      (_) => FakeBackend.json({'items': [], 'nextCursor': null,'totalCount':null}),
    );
    await h.boot();
    await pumpScreen(tester, h, const SavedScreen());
    await tester.pumpAndSettle();
    await tester.tap(find.text('Source (2)'));
    await tester.pumpAndSettle();
    final words = await english();
    await tester.tap(find.byTooltip(words.savedRenameCollection));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'Untouched');
    await tester.tap(find.text(words.actionCancel));
    await tester.pumpAndSettle();
    expect(find.byType(AlertDialog), findsNothing);
    expect(find.text('Source (2)'), findsOneWidget);
    expect(h.backend.calls('POST', _rename), isEmpty);
  });

  testWidgets(
    'verified move reloads and selects the actual merged collection',
    (tester) async {
      final h = TestHarness();
      var moved = false;
      h.backend.on(
        'GET',
        _collections,
        (_) => FakeBackend.json(
          moved
              ? [_row('Destination', 5)]
              : [_row('Source', 2), _row('Destination', 3)],
        ),
      );
      h.backend.on('POST', _rename, (request) {
        expect(jsonDecode(request.body), {
          'from': 'Source',
          'to': 'Destination',
        });
        moved = true;
        return FakeBackend.json({'moved': 2});
      });
      await _submit(tester, h);
      expect(find.text('Destination (5)'), findsOneWidget);
      expect(find.text('Destination (2)'), findsNothing);
      expect(find.text('Source (2)'), findsNothing);
      expect(
        find.descendant(
          of: find.byType(AppBar),
          matching: find.text('Destination'),
        ),
        findsOneWidget,
      );
      expect(h.backend.calls('POST', _rename), hasLength(1));
      expect(h.backend.calls('GET', _collections), hasLength(2));
    },
  );

  for (final entry in <(String, int, Object)>[
    ('zero', 200, {'moved': 0}),
    ('number as string', 200, {'moved': '2'}),
    ('partial', 200, {}),
    ('accepted', 202, {'moved': 2}),
    ('expired or revoked session', 401, {'code': 'UNAUTHENTICATED'}),
    ('source no longer available', 404, {'code': 'NOT_FOUND'}),
  ]) {
    testWidgets('${entry.$1} requires deliberate current list read only', (
      tester,
    ) async {
      final h = TestHarness();
      var reads = 0;
      h.backend.on('GET', _collections, (_) {
        reads++;
        if (reads == 2) {
          return FakeBackend.json([
            {'name': 'Destination'},
          ]);
        }
        if (reads == 3) return FakeBackend.json([_row('Destination', 5)]);
        return FakeBackend.json([_row('Source', 2), _row('Destination', 3)]);
      });
      h.backend.on(
        'POST',
        _rename,
        (_) => FakeBackend.json(entry.$3, entry.$2),
      );
      await _submit(tester, h);
      final words = await english();
      expect(find.text(words.savedRenameUnconfirmed), findsOneWidget);
      expect(find.text(words.savedRenamed('Destination')), findsNothing);
      expect(find.text('Source (2)'), findsOneWidget);
      expect(h.backend.calls('GET', _collections), hasLength(1));
      final rename = find.widgetWithIcon(
        IconButton,
        Icons.drive_file_rename_outline,
      );
      expect(tester.widget<IconButton>(rename).onPressed, isNull);
      await tester.tap(find.text(words.savedCollectionsRetry));
      await tester.pumpAndSettle();
      expect(find.text(words.savedRenameUnconfirmed), findsOneWidget);
      expect(find.text('Source (2)'), findsOneWidget);
      await tester.tap(find.text(words.savedCollectionsRetry));
      await tester.pumpAndSettle();
      expect(find.text(words.savedRenameUnconfirmed), findsNothing);
      expect(find.text(words.savedRenamed('Destination')), findsNothing);
      expect(find.text('Destination (5)'), findsOneWidget);
      expect(h.backend.calls('POST', _rename), hasLength(1));
      expect(h.backend.calls('GET', _collections), hasLength(3));
      expect(h.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
    });
  }

  for (final switchActor in [false, true]) {
    testWidgets(
      'late positive receipt after session replacement: $switchActor',
      (tester) async {
        final h = TestHarness();
        final held = Completer<Object?>();
        h.backend.on(
          'GET',
          _collections,
          (_) => FakeBackend.json([_row('Source', 2), _row('Destination', 3)]),
        );
        h.backend.on('POST', _rename, (_) => held.future);
        await _submit(tester, h);
        expect(h.backend.calls('POST', _rename), hasLength(1));
        if (switchActor) {
          h.backend.on(
            'GET',
            '/api/v1/users/me',
            (_) => {...viewerProfile, 'userId': 'different-fixture-user'},
          );
          h.backend.on('GET',_collections,(_)=>FakeBackend.json([_row('Replacement',1)]));
        }
        await h.services.session.adoptSession(
          const TokenPair(
            accessToken: 'alternate-fixture-token',
            refreshToken: 'alternate-fixture-refresh',
          ),
        );
        held.complete(FakeBackend.json({'moved': 2}));
        await tester.pumpAndSettle();
        final words = await english();
        expect(find.text(words.savedRenamed('Destination')), findsNothing);
        expect(find.text('Source (2)'),findsNothing);
        expect(find.text(words.savedRenameUnconfirmed),switchActor?findsNothing:findsOneWidget);
        expect(h.backend.calls('POST',_rename),hasLength(1));
        expect(h.backend.calls('GET',_collections),hasLength(switchActor?2:1));
        if(switchActor) {
          expect(find.text('Replacement (1)'),findsOneWidget);
        } else {
          await tester.tap(find.text(words.savedCollectionsRetry));
          await tester.pumpAndSettle();
          expect(find.text('Source (2)'),findsOneWidget);
          expect(find.text(words.savedRenameUnconfirmed),findsNothing);
          expect(find.text(words.savedRenamed('Destination')),findsNothing);
          expect(h.backend.calls('GET',_collections),hasLength(2));
        }
        expect(h.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
      },
    );
  }
}
