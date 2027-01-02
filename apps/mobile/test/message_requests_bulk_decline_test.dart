import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/messages/message_requests_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/router.dart';
import 'package:nexora_mobile/src/services/services.dart';
import 'package:nexora_mobile/src/theme/theme.dart';

import 'support/harness.dart';

const tray = '/api/v1/message-requests';
String id(int value) =>
    '00000000-0000-4000-8000-${value.toString().padLeft(12, '0')}';
String request(int index) => id(100 + index);
String decline(int index) => '$tray/${request(index)}/decline';
String title(int index) => 'Synthetic request $index';

Map<String, Object?> row(int index, {String viewer = 'u-me'}) => {
  'id': id(200 + index),
  'type': 'DIRECT',
  'participants': [
    {'userId': viewer, 'handle': 'viewer', 'left': false},
    {
      'userId': id(300 + index),
      'handle': 'sender$index',
      'displayName': title(index),
      'left': false,
    },
  ],
  'request': {
    'requestId': request(index),
    'state': 'PENDING',
    'incoming': true,
  },
  'unreadCount': 1,
  'unreadCapped': false,
  'createdAt': '2026-12-01T00:00:00Z',
  'readOnly': false,
};

class Fixture {
  Fixture() {
    addTearDown(h.services.dispose);
    h.backend.on(
      'GET',
      tray,
      (_) => [for (final number in visible) row(number, viewer: viewer)],
    );
  }
  final h = TestHarness();
  List<int> visible = [1, 2, 3];
  String viewer = 'u-me';
  late GoRouter router;

  Future<void> open(
    WidgetTester t, {
    Locale locale = const Locale('en'),
  }) async {
    await h.boot();
    router = buildRouter(h.services);
    addTearDown(router.dispose);
    router.go('/messages/requests');
    await t.pumpWidget(
      NexoraScope(
        services: h.services,
        child: MaterialApp.router(
          theme: nexoraLightTheme,
          locale: locale,
          localizationsDelegates: L10n.localizationsDelegates,
          supportedLocales: L10n.supportedLocales,
          routerConfig: router,
        ),
      ),
    );
    await t.pumpAndSettle();
    expect(find.byType(MessageRequestsScreen), findsOneWidget);
  }

  List<String> get writes => h.backend
      .calls('POST', '$tray/*/decline')
      .map((r) => r.url.path)
      .toList();

  void success(int index) {
    h.backend.on('POST', decline(index), (_) {
      visible = visible.where((value) => value != index).toList();
      return FakeBackend.json(null, 204);
    });
  }

  Future<void> select(WidgetTester t, List<int> ids) async {
    final button = find.byKey(const Key('request-bulk-select'));
    await t.ensureVisible(button);
    await t.tap(button);
    await t.pumpAndSettle();
    for (final i in ids) {
      final checkbox = find.byKey(ValueKey('request-select-${request(i)}'));
      await t.ensureVisible(checkbox);
      await t.tap(checkbox);
      await t.pumpAndSettle();
    }
  }

  Future<void> confirmDialog(WidgetTester t) async {
    final button = find.byKey(const Key('request-bulk-decline'));
    await t.ensureVisible(button);
    await t.tap(button);
    await t.pumpAndSettle();
  }

  Future<void> confirm(WidgetTester t, L10n words, {bool settle = true}) async {
    await t.tap(
      find.widgetWithText(TextButton, words.messageRequestsBulkDecline),
    );
    if (settle) {
      await t.pumpAndSettle();
    } else {
      await t.pump(const Duration(milliseconds: 400));
      await t.pump();
    }
  }
}

void main() {
  testWidgets(
    'registered requests: explicit subset, count, cancel, and exact sequential acknowledgements',
    (t) async {
      final f = Fixture();
      f.success(1);
      f.success(3);
      await f.open(t);
      final words = await english();
      expect(f.writes, isEmpty);
      await f.select(t, [1, 3]);
      expect(find.text(words.messageRequestsBulkSelected(2)), findsOneWidget);
      await f.confirmDialog(t);
      expect(
        find.text(words.messageRequestsBulkConfirmBody(2)),
        findsOneWidget,
      );
      expect(f.writes, isEmpty);
      await t.tap(find.widgetWithText(TextButton, words.actionCancel).last);
      await t.pumpAndSettle();
      expect(f.writes, isEmpty);
      await f.confirmDialog(t);
      await f.confirm(t, words);
      expect(f.writes, [decline(1), decline(3)]);
      expect(
        find.text(words.messageRequestsBulkResult(2, 0, 0)),
        findsOneWidget,
      );
      expect(find.text(title(1)), findsNothing);
      expect(find.text(title(3)), findsNothing);
      expect(find.text(title(2)), findsOneWidget);
      expect(f.h.backend.calls('POST', '$tray/*/accept'), isEmpty);
      expect(f.h.backend.calls('GET', tray), hasLength(1));
    },
  );

  for (final (status, code) in [
    (503, 'DEPENDENCY_UNAVAILABLE'),
    (409, 'CONFLICT'),
    (200, 'WRONG_STATUS'),
  ]) {
    testWidgets(
      'stops on $status missing exact acknowledgement, review does not replay and unsent stays selectable',
      (t) async {
        final f = Fixture();
        f.success(1);
        f.success(3);
        f.h.backend.on(
          'POST',
          decline(2),
          (_) => FakeBackend.json({
            'error': {'code': code, 'message': 'Synthetic outcome'},
          }, status),
        );
        await f.open(t);
        final words = await english();
        await f.select(t, [1, 2, 3]);
        await f.confirmDialog(t);
        await f.confirm(t, words);
        expect(f.writes, [decline(1), decline(2)]);
        expect(
          find.text(words.messageRequestsBulkResult(1, 1, 1)),
          findsOneWidget,
        );
        expect(find.text(title(1)), findsNothing);
        expect(find.text(title(2)), findsOneWidget);
        expect(find.text(title(3)), findsOneWidget);
        expect(find.text(words.messageRequestsBulkReviewRow), findsOneWidget);
        final review = find.byKey(const Key('request-bulk-review'));
        await t.ensureVisible(review);
        await t.tap(review);
        await t.pumpAndSettle();
        expect(f.writes, [decline(1), decline(2)]);
        expect(f.h.backend.calls('GET', tray), hasLength(2));
        await f.select(t, [3]);
        final attempted = t.widget<Checkbox>(
          find.byKey(ValueKey('request-select-${request(2)}')),
        );
        expect(attempted.onChanged, isNull);
        expect(attempted.value, isFalse);
        await f.confirmDialog(t);
        await f.confirm(t, words);
        expect(f.writes, [decline(1), decline(2), decline(3)]);
        expect(
          find.text(words.messageRequestsBulkResult(1, 0, 0)),
          findsOneWidget,
        );
      },
    );
  }

  testWidgets(
    'retiring the registered route while one request is held prevents all remaining writes even on return',
    (t) async {
      final f = Fixture();
      final gate = Completer<Object?>();
      f.h.backend.on('POST', decline(1), (_) => gate.future);
      f.success(2);
      await f.open(t);
      final words = await english();
      await f.select(t, [1, 2]);
      await f.confirmDialog(t);
      await f.confirm(t, words, settle: false);
      expect(f.writes, [decline(1)]);
      unawaited(f.router.push('/settings'));
      await t.pumpAndSettle();
      f.router.pop();
      await t.pumpAndSettle();
      expect(find.byType(MessageRequestsScreen), findsOneWidget);
      gate.complete(FakeBackend.json(null, 204));
      await t.pumpAndSettle();
      expect(f.writes, [decline(1)]);
      expect(find.text(words.messageRequestsBulkReviewRow), findsOneWidget);
      expect(find.text(words.messageRequestsBulkResult(2, 0, 0)), findsNothing);
    },
  );

  testWidgets(
    'owner replacement during held decline retires the batch and result',
    (t) async {
      final f = Fixture();
      final gate = Completer<Object?>();
      f.h.backend.on('POST', decline(1), (_) => gate.future);
      f.success(2);
      await f.open(t);
      final words = await english();
      await f.select(t, [1, 2]);
      await f.confirmDialog(t);
      await f.confirm(t, words, settle: false);
      expect(f.writes, [decline(1)]);
      f.viewer = 'synthetic-replacement';
      f.visible = [];
      f.h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': f.viewer},
      );
      await f.h.services.session.adoptSession(
        const TokenPair(
          accessToken: 'replacement-access',
          refreshToken: 'replacement-refresh',
        ),
      );
      await t.pumpAndSettle();
      gate.complete(FakeBackend.json(null, 204));
      await t.pumpAndSettle();
      expect(f.writes, [decline(1)]);
      expect(find.text(title(1)), findsNothing);
      expect(find.text(title(2)), findsNothing);
      expect(find.text(words.messageRequestsBulkResult(2, 0, 0)), findsNothing);
      expect(find.text(words.messageRequestsBulkReviewRow), findsNothing);
    },
  );

  testWidgets(
    'Arabic 320x480 selection dialog remains readable and cancel leaves all requests untouched',
    (t) async {
      await t.binding.setSurfaceSize(const Size(320, 480));
      addTearDown(() => t.binding.setSurfaceSize(null));
      final f = Fixture();
      await f.open(t, locale: const Locale('ar'));
      await f.select(t, [1]);
      await f.confirmDialog(t);
      final context = t.element(find.byType(AlertDialog));
      final words = L10n.of(context);
      expect(Directionality.of(context), TextDirection.rtl);
      expect(
        find.text(words.messageRequestsBulkConfirmBody(1)),
        findsOneWidget,
      );
      expect(t.takeException(), isNull);
      await t.tap(find.widgetWithText(TextButton, words.actionCancel).last);
      await t.pumpAndSettle();
      expect(f.writes, isEmpty);
    },
  );

  testWidgets(
    'all selected acknowledgement counts remain visible on an empty tray',
    (t) async {
      final f = Fixture();
      f.visible = [1, 2];
      f.success(1);
      f.success(2);
      await f.open(t);
      final words = await english();
      await f.select(t, [1, 2]);
      await f.confirmDialog(t);
      await f.confirm(t, words);
      expect(f.writes, [decline(1), decline(2)]);
      expect(
        find.text(words.messageRequestsBulkResult(2, 0, 0)),
        findsOneWidget,
      );
      expect(find.text(words.messageRequestsEmptyBody), findsOneWidget);
      expect(find.byKey(const Key('request-bulk-select')), findsNothing);
    },
  );

  testWidgets(
    'same owner credential renewal retires held batch and requires a fresh tray without replay',
    (t) async {
      final f = Fixture();
      final held = Completer<Object?>();
      f.h.backend.on('POST', decline(1), (_) => held.future);
      f.success(2);
      await f.open(t);
      final words = await english();
      await f.select(t, [1, 2]);
      await f.confirmDialog(t);
      await f.confirm(t, words, settle: false);
      expect(f.writes, [decline(1)]);
      final epoch = f.h.services.api.credentialEpoch;
      final session = f.h.services.api.sessionGeneration;
      var reads = 0;
      const probe = '/api/v1/synthetic-renew-probe';
      f.h.backend
        ..on(
          'GET',
          probe,
          (_) => ++reads == 1
              ? FakeBackend.json({
                  'error': {'code': 'UNAUTHORIZED'},
                }, 401)
              : {'count': 1},
        )
        ..on(
          'POST',
          '/api/v1/auth/refresh',
          (_) => {'accessToken': 'renewed', 'refreshToken': 'renewed-refresh'},
        );
      await f.h.services.api.get(probe);
      await t.pumpAndSettle();
      expect(f.h.services.api.sessionGeneration, session);
      expect(f.h.services.api.credentialEpoch, isNot(epoch));
      held.complete(FakeBackend.json(null, 204));
      await t.pumpAndSettle();
      expect(f.writes, [decline(1)]);
      expect(
        t
            .widget<TextButton>(find.byKey(const Key('request-bulk-select')))
            .onPressed,
        isNull,
      );
      expect(find.text(words.messageRequestsBulkReviewRow), findsOneWidget);
      await t.tap(find.byKey(const Key('request-bulk-review')));
      await t.pumpAndSettle();
      expect(f.h.backend.calls('GET', tray), hasLength(2));
      await f.select(t, [2]);
      final attempted = t.widget<Checkbox>(
        find.byKey(ValueKey('request-select-${request(1)}')),
      );
      expect(attempted.onChanged, isNull);
      await f.confirmDialog(t);
      await f.confirm(t, words);
      expect(f.writes, [decline(1), decline(2)]);
    },
  );
}
