import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/events/event_create_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/services/services.dart';
import 'package:nexora_mobile/src/theme/theme.dart';

import 'event_editor_review_receipt_test.dart' as editor;
import 'support/harness.dart';

const target = '00000000-0000-4000-8000-000000000812';
const detail = '${editor.path}/${editor.id}';
const invites = '$detail/invites';
const host = '00000000-0000-4000-8000-000000000813';
const cohost = '00000000-0000-4000-8000-000000000814';
Map<String, Object?> event(
  String visibility, {
  String id = editor.id,
  String? link = editor.originalLink,
  String owner = 'u-me',
  List<String> cohosts = const [],
}) => {
  ...editor.baseline(),
  'id': id,
  'visibility': visibility,
  'hostId': owner,
  'onlineUrl': link,
  'cohostIds': cohosts,
};
Finder option(String value) => find.byWidgetPredicate(
  (widget) => widget is RadioListTile<String> && widget.value == value,
);
Future<void> choose(WidgetTester t, String value) async {
  final item = option(value);
  if (item.evaluate().isEmpty) {
    await t.scrollUntilVisible(
      item,
      150,
      scrollable: find.byType(Scrollable).first,
    );
  }
  await t.ensureVisible(item);
  await t.pumpAndSettle();
  await t.tap(item);
  await t.pumpAndSettle();
}

Future<void> revealReview(WidgetTester t, Finder finder) async {
  if (finder.evaluate().isEmpty) {
    await t.scrollUntilVisible(
      finder,
      -150,
      scrollable: find.byType(Scrollable).first,
    );
  }
  await t.ensureVisible(finder);
  await t.pumpAndSettle();
}

Future<void> openEdit(WidgetTester t, TestHarness h) async {
  final router = GoRouter(
    routes: [
      GoRoute(
        path: '/',
        builder: (_, _) => const Scaffold(body: Text('fixture host route')),
      ),
      GoRoute(
        path: '/e/${editor.id}/edit',
        builder: (_, _) => const EventCreateScreen(eventId: editor.id),
      ),
    ],
  );
  addTearDown(router.dispose);
  await t.pumpWidget(
    NexoraScope(
      services: h.services,
      child: MaterialApp.router(
        theme: nexoraLightTheme,
        locale: const Locale('en'),
        localizationsDelegates: const [
          L10n.delegate,
          GlobalMaterialLocalizations.delegate,
          GlobalWidgetsLocalizations.delegate,
          GlobalCupertinoLocalizations.delegate,
        ],
        supportedLocales: L10n.supportedLocales,
        routerConfig: router,
      ),
    ),
  );
  unawaited(router.push('/e/${editor.id}/edit'));
  await t.pumpAndSettle();
}

void main() {
  testWidgets(
    'create exact invite-only event native201, no automatic invitations, current draft marker',
    (t) async {
      final h = await editor.fixture(), l = await english();
      h.backend.on('POST', editor.path, (r) {
        final body = Map<String, dynamic>.from(jsonDecode(r.body) as Map);
        expect(body['visibility'], 'PRIVATE');
        expect(body['communityId'], isNull);
        expect(editor.marker(h, 'create:personal')['payload'], body);
        return FakeBackend.json(editor.view(body), 201);
      });
      await pumpScreen(t, h, const EventCreateScreen());
      await t.pumpAndSettle();
      await editor.typeTitle(t, 'Synthetic invite-only event');
      await choose(t, 'PRIVATE');
      expect(find.text(l.eventCreatePrivateBody), findsOneWidget);
      await t.tap(find.widgetWithText(FilledButton, l.communityCreateSubmit));
      await t.pumpAndSettle();
      expect(find.text('route:/e/${editor.id}'), findsOneWidget);
      expect(h.backend.calls('POST', editor.path), hasLength(1));
      expect(h.backend.calls('POST', invites), isEmpty);
    },
  );

  testWidgets(
    'community event retains exact current container; PRIVATE personal choice unavailable',
    (t) async {
      final h = await editor.fixture();
      h.backend.on(
        'GET',
        '/api/v1/communities/${editor.community}',
        (_) => {
          'id': editor.community,
          'name': 'Current synthetic group',
          'canRead': true,
          'viewerBanned': false,
          'viewerRole': 'MEMBER',
        },
      );
      await pumpScreen(
        t,
        h,
        const EventCreateScreen(communityId: editor.community),
      );
      await t.pumpAndSettle();
      expect(find.byType(RadioGroup<String>), findsNothing);
      expect(option('PRIVATE'), findsNothing);
      expect(h.backend.calls('POST', editor.path), isEmpty);
    },
  );

  testWidgets(
    'existing personal event narrows to PRIVATE via exact current manager sparse PATCH without sending invitations',
    (t) async {
      final h = await editor.fixture();
      final l = await english();
      var current = event('PUBLIC');
      h.backend
        ..on('GET', detail, (_) => current)
        ..on('PATCH', detail, (r) {
          final body = Map<String, dynamic>.from(jsonDecode(r.body) as Map);
          expect(body, {'visibility': 'PRIVATE'});
          expect(editor.marker(h, 'edit:${editor.id}')['payload'], body);
          current = {...current, ...body};
          return current;
        });
      await openEdit(t, h);
      await choose(t, 'PRIVATE');
      await t.tap(find.widgetWithText(FilledButton, l.eventEditSave));
      await t.pumpAndSettle();
      expect(find.text('fixture host route'), findsOneWidget);
      expect(h.backend.calls('GET', detail), hasLength(2));
      expect(h.backend.calls('PATCH', detail), hasLength(1));
      expect(h.backend.calls('POST', invites), isEmpty);
    },
  );

  testWidgets(
    'widening existing PRIVATE asks explicit current confirmation, cancel sends nothing, exact confirmed sparse change',
    (t) async {
      final h = await editor.fixture(), l = await english();
      var current = event('PRIVATE');
      h.backend
        ..on('GET', detail, (_) => current)
        ..on('PATCH', detail, (r) {
          expect(jsonDecode(r.body), {'visibility': 'PUBLIC'});
          current = {...current, 'visibility': 'PUBLIC'};
          return current;
        });
      await openEdit(t, h);
      await choose(t, 'PUBLIC');
      await t.tap(find.widgetWithText(FilledButton, l.eventEditSave));
      await t.pumpAndSettle();
      expect(find.text(l.eventPrivateWidenTitle), findsOneWidget);
      expect(h.backend.calls('PATCH', detail), isEmpty);
      await t.tap(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.text(l.actionCancel),
        ),
      );
      await t.pumpAndSettle();
      expect(h.backend.calls('PATCH', detail), isEmpty);
      expect(
        await h.services.store.readEventReview(
          'edit:${editor.id}',
          viewerId: 'u-me',
        ),
        isNull,
      );
      await t.tap(find.widgetWithText(FilledButton, l.eventEditSave));
      await t.pumpAndSettle();
      await t.tap(find.text(l.eventPrivateWidenConfirm));
      await t.pumpAndSettle();
      expect(h.backend.calls('PATCH', detail), hasLength(1));
      expect(h.backend.calls('POST', invites), isEmpty);
    },
  );

  testWidgets(
    'current authorized cohost can explicitly widen private event per native manager policy',
    (t) async {
      final h = TestHarness(), l = await english();
      var current = event('PRIVATE', owner: host, cohosts: [cohost]);
      h.backend
        ..on(
          'GET',
          '/api/v1/users/me',
          (_) => {...viewerProfile, 'userId': cohost},
        )
        ..on('GET', detail, (_) => current)
        ..on('PATCH', detail, (r) {
          expect(jsonDecode(r.body), {'visibility': 'FRIENDS'});
          current = {...current, 'visibility': 'FRIENDS'};
          return current;
        });
      await h.boot();
      await openEdit(t, h);
      await choose(t, 'FRIENDS');
      await t.tap(find.widgetWithText(FilledButton, l.eventEditSave));
      await t.pumpAndSettle();
      expect(find.text(l.eventPrivateWidenTitle), findsOneWidget);
      await t.tap(find.text(l.eventPrivateWidenConfirm));
      await t.pumpAndSettle();
      expect(h.backend.calls('PATCH', detail), hasLength(1));
    },
  );

  testWidgets(
    'fresh changed private event before confirmed widening: no write or stale joining link',
    (t) async {
      final h = await editor.fixture(), l = await english();
      final original = event('PRIVATE');
      h.backend.on('GET', detail, (_) => original);
      await pumpScreen(t, h, const EventCreateScreen(eventId: editor.id));
      await t.pumpAndSettle();
      await choose(t, 'PUBLIC');
      await t.tap(find.widgetWithText(FilledButton, l.eventEditSave));
      await t.pumpAndSettle();
      h.backend.on(
        'GET',
        detail,
        (_) => {
          ...original,
          'title': 'Changed current event',
          'onlineUrl': 'https://meeting.example.invalid/new-current',
        },
      );
      await t.tap(find.text(l.eventPrivateWidenConfirm));
      await t.pumpAndSettle();
      await revealReview(t, find.text(l.eventEditorChanged));
      expect(find.text(l.eventEditorChanged), findsOneWidget);
      expect(h.backend.calls('PATCH', detail), isEmpty);
      final link = find.byKey(const Key('event-online-join-link'));
      if (link.evaluate().isEmpty) {
        await t.scrollUntilVisible(
          link,
          150,
          scrollable: find.byType(Scrollable).first,
        );
      }
      await t.ensureVisible(link);
      await t.pumpAndSettle();
      expect(
        t.widget<TextFormField>(link).controller!.text,
        'https://meeting.example.invalid/new-current',
      );
      expect(find.text(editor.originalLink), findsNothing);
      expect(
        await h.services.store.readEventReview(
          'edit:${editor.id}',
          viewerId: 'u-me',
        ),
        isNull,
      );
    },
  );

  testWidgets(
    'old owner widening modal retires and never dispatches replacement credentials',
    (t) async {
      final h = await editor.fixture(), l = await english();
      final current = event('PRIVATE');
      h.backend.on('GET', detail, (_) => current);
      await pumpScreen(t, h, const EventCreateScreen(eventId: editor.id));
      await t.pumpAndSettle();
      await choose(t, 'PUBLIC');
      await t.tap(find.widgetWithText(FilledButton, l.eventEditSave));
      await t.pumpAndSettle();
      expect(find.text(l.eventPrivateWidenConfirm), findsOneWidget);
      await editor.replace(h);
      await t.pumpAndSettle();
      expect(find.text(l.eventPrivateWidenConfirm), findsNothing);
      expect(find.text(editor.originalLink), findsNothing);
      expect(h.backend.calls('PATCH', detail), isEmpty);
    },
  );

  testWidgets(
    'same-owner reused event editor target retires old private fields and late prior read',
    (t) async {
      final h = await editor.fixture(), held = Completer<Object?>();
      final current = event('PRIVATE');
      h.backend
        ..on('GET', detail, (_) => current)
        ..on('GET', '${editor.path}/$target', (_) => held.future);
      final selected = ValueNotifier(editor.id);
      addTearDown(selected.dispose);
      await pumpScreen(
        t,
        h,
        ValueListenableBuilder<String>(
          valueListenable: selected,
          builder: (_, id, _) => EventCreateScreen(eventId: id),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('Server original event'), findsOneWidget);
      selected.value = target;
      await t.pump();
      expect(find.text('Server original event'), findsNothing);
      expect(find.text(editor.originalLink), findsNothing);
      held.complete({
        ...event(
          'PUBLIC',
          id: target,
          link: 'https://meeting.example.invalid/replacement-current',
        ),
        'title': 'Replacement event',
      });
      await t.pumpAndSettle();
      expect(find.text('Replacement event'), findsOneWidget);
      expect(find.text(editor.originalLink), findsNothing);
      expect(h.backend.calls('PATCH', detail), isEmpty);
    },
  );

  testWidgets(
    'ambiguous private create durable current review never sends invites or automatic duplicate',
    (t) async {
      final h = await editor.fixture(), l = await english();
      h.backend.on('POST', editor.path, (_) => http.Response('{}', 503));
      await pumpScreen(t, h, const EventCreateScreen());
      await t.pumpAndSettle();
      await editor.typeTitle(t, 'Private attempt fixture');
      await choose(t, 'PRIVATE');
      await t.tap(find.widgetWithText(FilledButton, l.communityCreateSubmit));
      await t.pumpAndSettle();
      await revealReview(t, find.text(l.eventEditorReviewRequired));
      expect(find.text(l.eventEditorReviewRequired), findsOneWidget);
      expect(
        editor.marker(h, 'create:personal')['payload']['visibility'],
        'PRIVATE',
      );
      expect(h.backend.calls('POST', editor.path), hasLength(1));
      expect(h.backend.calls('POST', invites), isEmpty);
    },
  );
}
