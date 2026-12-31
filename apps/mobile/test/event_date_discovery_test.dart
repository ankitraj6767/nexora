import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/features/events/events_screen.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';

import 'event_lists_owner_scope_test.dart' as f;
import 'support/harness.dart';

const datePath = '/api/v1/events/by-date';
const next = 'opaque+/date==';
const firstDay = '2027-01-01';
const lastDay = '2027-01-02';
const dateKey = Key('event-date-range');
const clearKey = Key('event-date-clear');

Map<String, Object?> row(String starts, {String title = 'UTC date result'}) => {
  ...f.item(f.newId, title),
  'startsAt': starts,
};

Future<void> open(WidgetTester t, TestHarness h) async {
  await bootApp(t, h);
  await t.pumpAndSettle();
  GoRouter.of(t.element(find.byType(HomeShell))).push('/events');
  await t.pumpAndSettle();
  expect(find.byType(EventsScreen), findsOneWidget);
  expect(t.takeException(), isNull);
}

Future<void> choose(
  WidgetTester t,
  DateTime start,
  DateTime end, {
  bool apply = true,
}) async {
  await t.ensureVisible(find.byKey(dateKey));
  await t.tap(find.byKey(dateKey));
  await t.pumpAndSettle();
  final dialog = find.byType(DateRangePickerDialog);
  expect(dialog, findsOneWidget);
  final context = t.element(dialog);
  final material = MaterialLocalizations.of(context);
  final l = L10n.of(context);
  final fields = find.descendant(of: dialog, matching: find.byType(TextField));
  expect(fields, findsNWidgets(2));
  await t.enterText(fields.at(0), material.formatCompactDate(start));
  await t.enterText(fields.at(1), material.formatCompactDate(end));
  await t.tap(
    find.text(apply ? l.eventDateRangeApply : l.actionCancel).hitTestable(),
  );
  await t.pumpAndSettle();
}

void main() {
  test(
    'literal server date range verifies UTC membership and does not use the current device clock',
    () async {
      if (Platform.environment['TZ'] == 'Asia/Kolkata') {
        final localMidnight = DateTime(2027, 1, 1);
        expect(
          localMidnight.timeZoneOffset,
          const Duration(hours: 5, minutes: 30),
        );
        expect(localMidnight.toUtc().day, 31);
      }
      final h = await f.fixture();
      final service = h.services.events;
      h.backend.on('GET', datePath, (r) {
        expect(r.url.queryParameters, {
          'from': firstDay,
          'through': lastDay,
          'limit': '20',
          'cursor': next,
        });
        return f.page([row('2027-01-02T23:59:59.999999Z')]);
      });
      expect(
        (await service.discoverByDate(
          from: firstDay,
          through: lastDay,
          cursor: next,
        )).items.single.title,
        'UTC date result',
      );
      for (final invalid in [
        '2027-02-29',
        '2027-01-32',
        '2027-1-01',
        '0000-01-01',
        '2027-01-01T00:00Z',
      ]) {
        expect(
          () => service.discoverByDate(from: invalid, through: lastDay),
          throwsFormatException,
        );
      }
      expect(
        () => service.discoverByDate(from: lastDay, through: firstDay),
        throwsFormatException,
      );
      for (final malformed in [
        row('2027-01-03T00:00:00Z'),
        {...row('2027-01-01T09:00:00Z'), 'visibility': 'PRIVATE'},
        {...row('2027-01-01T09:00:00Z'), 'state': 'CANCELLED'},
        row('2027-01-01T09:00:00'),
      ]) {
        h.backend.on('GET', datePath, (_) => f.page([malformed]));
        await expectLater(
          service.discoverByDate(from: firstDay, through: lastDay),
          throwsA(anything),
        );
      }
      expect(h.backend.calls('GET', f.upcoming), isEmpty);
    },
  );

  testWidgets(
    'actual Discover route Cancel no read, Apply forwards literal UTC pair and exact empty continuation, Clear restores default',
    (t) async {
      final h = await f.fixture();
      h.backend.on(
        'GET',
        f.upcoming,
        (_) => f.page([f.item(f.oldId, 'Default upcoming')]),
      );
      h.backend.on('GET', datePath, (r) {
        expect(r.url.queryParameters['from'], firstDay);
        expect(r.url.queryParameters['through'], lastDay);
        expect(r.url.queryParameters['limit'], '20');
        final cursor = r.url.queryParameters['cursor'];
        if (cursor == null) return f.page([], next: next);
        expect(cursor, next);
        return f.page([row('2027-01-02T00:00:00Z')]);
      });
      await open(t, h);
      final l = await english();
      expect(find.text('Default upcoming'), findsOneWidget);
      await choose(t, DateTime(2027, 1, 1), DateTime(2027, 1, 2), apply: false);
      expect(h.backend.calls('GET', datePath), isEmpty);
      expect(find.text('Default upcoming'), findsOneWidget);
      await choose(t, DateTime(2027, 1, 1), DateTime(2027, 1, 2));
      expect(h.backend.calls('GET', datePath), hasLength(1));
      expect(find.text('$firstDay – $lastDay'), findsOneWidget);
      expect(find.text('Default upcoming'), findsNothing);
      await t.tap(find.text(l.ownListLoadMore).hitTestable());
      await t.pumpAndSettle();
      expect(find.text('UTC date result'), findsOneWidget);
      expect(h.backend.calls('GET', datePath), hasLength(2));
      await t.tap(find.byKey(clearKey));
      await t.pumpAndSettle();
      expect(find.text('Default upcoming'), findsOneWidget);
      expect(find.text('UTC date result'), findsNothing);
      expect(h.backend.calls('GET', datePath), hasLength(2));
      expect(h.backend.calls('GET', f.upcoming), hasLength(2));
      expect(t.takeException(), isNull);
    },
  );

  testWidgets(
    'transient continuation retries same opaque token; invalid cursor requires explicit filtered first-page reload',
    (t) async {
      final h = await f.fixture();
      var attempts = 0;
      h.backend.on('GET', datePath, (r) {
        expect(r.url.queryParameters['from'], firstDay);
        expect(r.url.queryParameters['through'], lastDay);
        final c = r.url.queryParameters['cursor'];
        if (c == null) return f.page([], next: next);
        expect(c, next);
        return ++attempts == 1
            ? FakeBackend.json({
                'error': {
                  'code': 'DEPENDENCY_UNAVAILABLE',
                  'message': 'Temporary',
                },
              }, 503)
            : FakeBackend.json({
                'error': {'code': 'INVALID_CURSOR', 'message': 'Reload'},
              }, 400);
      });
      await open(t, h);
      final l = await english();
      await choose(t, DateTime(2027, 1, 1), DateTime(2027, 1, 2));
      await t.tap(find.text(l.ownListLoadMore));
      await t.pumpAndSettle();
      await t.tap(find.text(l.stateLoadMoreFailed).hitTestable());
      await t.pumpAndSettle();
      expect(attempts, 2);
      expect(find.text(l.eventDateRangeReload), findsOneWidget);
      await t.tap(find.text(l.eventDateRangeReload));
      await t.pumpAndSettle();
      expect(h.backend.calls('GET', datePath), hasLength(4));
      expect(
        h.backend.calls('GET', datePath).last.url.queryParameters['cursor'],
        isNull,
      );
      expect(h.backend.calls('GET', f.upcoming), hasLength(1));
    },
  );

  testWidgets(
    'late prior filter cannot reappear after Clear and owner replacement resets dates',
    (t) async {
      final h = await f.fixture();
      final held = Completer<Object?>();
      h.backend.on('GET', datePath, (_) => held.future);
      await open(t, h);
      // Apply while the filtered request remains held; don't settle an indeterminate spinner.
      await t.tap(find.byKey(dateKey));
      await t.pumpAndSettle();
      final dialog = find.byType(DateRangePickerDialog);
      final l = L10n.of(t.element(dialog)),
          material = MaterialLocalizations.of(t.element(dialog));
      final fields = find.descendant(
        of: dialog,
        matching: find.byType(TextField),
      );
      await t.enterText(
        fields.at(0),
        material.formatCompactDate(DateTime(2027, 1, 1)),
      );
      await t.enterText(
        fields.at(1),
        material.formatCompactDate(DateTime(2027, 1, 2)),
      );
      await t.tap(find.text(l.eventDateRangeApply));
      await t.pump();
      await t.pump(const Duration(milliseconds: 500));
      expect(h.backend.calls('GET', datePath), hasLength(1));
      await t.tap(find.byKey(clearKey));
      await t.pumpAndSettle();
      held.complete(
        f.page([row('2027-01-01T12:00:00Z', title: 'Retired filtered result')]),
      );
      await t.pumpAndSettle();
      expect(find.text('Retired filtered result'), findsNothing);
      h.backend.on(
        'GET',
        datePath,
        (_) => f.page([row('2027-01-01T12:00:00Z')]),
      );
      await choose(t, DateTime(2027, 1, 1), DateTime(2027, 1, 2));
      expect(find.byKey(clearKey), findsOneWidget);
      await f.replace(h);
      await t.pumpAndSettle();
      expect(find.byKey(clearKey), findsNothing);
      expect(find.text('UTC date result'), findsNothing);
    },
  );

  testWidgets(
    'small Arabic RTL Discover date control and Cancel remain usable',
    (t) async {
      final h = await f.fixture();
      await h.services.store.writeLocale('ar');
      t.view.physicalSize = const Size(320, 480);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      await open(t, h);
      expect(
        Directionality.of(t.element(find.byType(EventsScreen))),
        TextDirection.rtl,
      );
      await t.tap(find.byKey(dateKey));
      await t.pumpAndSettle();
      final dialog = find.byType(DateRangePickerDialog);
      expect(dialog, findsOneWidget);
      final l = L10n.of(t.element(dialog));
      await t.tap(find.text(l.actionCancel).hitTestable());
      await t.pumpAndSettle();
      expect(h.backend.calls('GET', datePath), isEmpty);
      h.backend.on('GET', datePath, (r) {
        expect(r.url.queryParameters['from'], firstDay);
        expect(r.url.queryParameters['through'], lastDay);
        return f.page([]);
      });
      await choose(t, DateTime(2027, 1, 1), DateTime(2027, 1, 2));
      expect(h.backend.calls('GET', datePath), hasLength(1));
      expect(find.text('$firstDay – $lastDay'), findsOneWidget);
      expect(t.takeException(), isNull);
    },
  );
  testWidgets(
    'date filter belongs only to Discover and preserves native Yours and Invitations routes',
    (t) async {
      final h = await f.fixture();
      h.backend.on('GET', datePath, (r) {
        expect(r.url.queryParameters['from'], firstDay);
        expect(r.url.queryParameters['through'], lastDay);
        return f.page([row('2027-01-01T09:00:00Z')]);
      });
      h.backend.on('GET', f.mine, (r) {
        expect(r.url.queryParameters.containsKey('from'), isFalse);
        expect(r.url.queryParameters.containsKey('through'), isFalse);
        return f.page([f.item(f.oldId, 'Own event')]);
      });
      h.backend.on('GET', f.invites, (r) {
        expect(r.url.queryParameters.containsKey('from'), isFalse);
        expect(r.url.queryParameters.containsKey('through'), isFalse);
        return f.page([f.item(f.oldId, 'Invited event', invited: true)]);
      });
      await open(t, h);
      final l = await english();
      await choose(t, DateTime(2027, 1, 1), DateTime(2027, 1, 2));
      expect(find.text('UTC date result'), findsOneWidget);
      await t.tap(find.text(l.eventListTabYours));
      await t.pumpAndSettle();
      expect(find.text('Own event'), findsOneWidget);
      expect(find.byKey(dateKey), findsNothing);
      await t.tap(find.text(l.communitiesInvitations));
      await t.pumpAndSettle();
      expect(find.text('Invited event'), findsOneWidget);
      expect(find.byKey(dateKey), findsNothing);
      await t.tap(find.text(l.eventListTabUpcoming));
      await t.pumpAndSettle();
      expect(find.text('$firstDay – $lastDay'), findsOneWidget);
      expect(find.text('UTC date result'), findsOneWidget);
      expect(h.backend.calls('GET', f.mine), isNotEmpty);
      expect(h.backend.calls('GET', f.invites), isNotEmpty);
      expect(t.takeException(), isNull);
    },
  );
}
