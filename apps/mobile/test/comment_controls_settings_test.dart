import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/comment_controls_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/models/comment_controls.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/settings/settings_screen.dart';

import 'support/harness.dart';

const path = '/api/v1/comments/controls';
Map<String, Object?> controls({
  String who = 'EVERYONE',
  String hold = 'NO_ONE',
  List<String> words = const [],
}) => {
  'whoCanComment': who,
  'holdForReviewFrom': hold,
  'blockedKeywords': words,
};

final save = find.byKey(const Key('comment-controls-save'));
final check = find.byKey(const Key('comment-controls-check'));
final add = find.byKey(const Key('comment-controls-add'));

class Fixture {
  Fixture({Map<String, Object?>? initial}) : current = initial ?? controls() {
    addTearDown(h.services.dispose);
    h.backend
      ..on('GET', path, (_) => current)
      ..on('PATCH', path, (r) {
        current = {...current, ...jsonDecode(r.body) as Map<String, dynamic>};
        return current;
      });
  }
  final h = TestHarness();
  Map<String, Object?> current;
  List<http.Request> get reads => h.backend.calls('GET', path);
  List<http.Request> get writes => h.backend.calls('PATCH', path);

  Future<void> open(WidgetTester t, {bool settle = true}) async {
    await bootApp(t, h);
    GoRouter.of(
      t.element(find.byType(HomeShell)),
    ).push('/settings/comment-controls');
    await t.pump();
    if (settle) await t.pumpAndSettle();
    expect(find.byType(CommentControlsScreen), findsOneWidget);
  }

  Future<void> tap(WidgetTester t, Finder target, {bool settle = true}) async {
    if (target.evaluate().isEmpty) {
      await t.scrollUntilVisible(
        target,
        180,
        scrollable: find
            .descendant(
              of: find.byType(CommentControlsScreen),
              matching: find.byType(Scrollable),
            )
            .first,
      );
    }
    await t.ensureVisible(target);
    await t.pumpAndSettle();
    expect(target.hitTestable(), findsOneWidget);
    await t.tap(target);
    await t.pump();
    if (settle) await t.pumpAndSettle();
  }

  Future<void> who(WidgetTester t, String label) async {
    final dropdown = find.byType(DropdownButtonFormField<String>).first;
    await tap(t, dropdown);
    await t.tap(find.text(label).last);
    await t.pumpAndSettle();
  }

  void exactWrites(int n) {
    expect(writes, hasLength(n));
    expect(writes.every((r) => !r.followRedirects), isTrue);
    expect(h.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
  }
}

void main() {
  testWidgets('registered Settings hub exposes actual comment controls', (
    t,
  ) async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    h.backend.on('GET', path, (_) => controls());
    await bootApp(t, h);
    GoRouter.of(t.element(find.byType(HomeShell))).push('/settings');
    await t.pumpAndSettle();
    expect(find.byType(SettingsScreen), findsOneWidget);
    final row = find.text('Comment controls');
    await t.scrollUntilVisible(
      row,
      150,
      scrollable: find.descendant(
        of: find.byKey(const Key('settings-hub-list')),
        matching: find.byType(Scrollable),
      ),
    );
    await t.ensureVisible(row);
    await t.pumpAndSettle();
    expect(row.hitTestable(), findsOneWidget);
    await t.tap(row);
    await t.pumpAndSettle();
    expect(h.backend.calls('GET', path), hasLength(1));
    expect(find.text('Review before they appear'), findsOneWidget);
    expect(h.backend.calls('PATCH', path), isEmpty);
  });
  test(
    'native stable keyword rows use Java strip and conservative ASCII normalization',
    () {
      expect(
        CommentControls.requestedKeywords([
          '  ALPHA  ',
          'alpha',
          '\u2003new phrase\u2003',
          '\u00a0kept\u00a0',
          'first\nsecond',
          '\u2007',
          '  ',
          'İ',
        ]),
        [
          'alpha',
          'new phrase',
          '\u00a0kept\u00a0',
          'first\nsecond',
          '\u2007',
          'İ',
        ],
      );
      expect(
        CommentControls.checked(
          controls(words: ['\u00a0word\u00a0', 'first\nsecond', 'بسم الله']),
        ),
        isNotNull,
      );
      for (final words in [
        ['UPPER'],
        ['alpha', 'alpha'],
        [''],
        ['\u2003word'],
        List.generate(101, (i) => 'word $i'),
      ]) {
        expect(CommentControls.checked(controls(words: words)), isNull);
      }
      expect(
        CommentControls.checked(
          controls(words: List.generate(100, (i) => 'word $i')),
        ),
        isNotNull,
      );
    },
  );

  testWidgets(
    'legacy EVERYONE review label stays unchanged and only dirty who field goes over wire',
    (t) async {
      final f = Fixture(
        initial: controls(hold: 'EVERYONE', words: ['alpha']),
      );
      await f.open(t);
      expect(
        find.text('Don’t hold by audience (existing setting)'),
        findsOneWidget,
      );
      await f.who(t, 'Friends');
      f.current = controls(hold: 'EVERYONE', words: ['updated elsewhere']);
      await f.tap(t, save);
      f.exactWrites(1);
      expect(jsonDecode(f.writes.single.body), {'whoCanComment': 'FRIENDS'});
      expect(f.reads, hasLength(2));
      expect(f.reads.every((r) => !r.followRedirects), isTrue);
      expect(find.text('Comment settings saved.'), findsOneWidget);
      final fields = find.byType(TextFormField);
      await t.ensureVisible(fields.first);
      expect(
        t.widget<TextFormField>(fields.first).initialValue,
        'updated elsewhere',
      );
    },
  );

  testWidgets(
    'fresh differing selected field prevents PATCH and requires explicit review/save',
    (t) async {
      final f = Fixture();
      await f.open(t);
      await f.who(t, 'Friends');
      f.current = controls(who: 'FOLLOWERS');
      await f.tap(t, save);
      f.exactWrites(0);
      expect(f.reads, hasLength(2));
      expect(find.textContaining('Current settings differ'), findsOneWidget);
      await f.tap(t, save);
      f.exactWrites(1);
      expect(jsonDecode(f.writes.single.body), {'whoCanComment': 'FRIENDS'});
      expect(f.reads, hasLength(3));
    },
  );

  testWidgets(
    'individual keyword field edits preserve embedded newline; explicit last removal clears',
    (t) async {
      final f = Fixture(initial: controls(words: ['first\nsecond']));
      await f.open(t);
      await f.tap(t, add);
      final fields = find.byType(TextFormField);
      await t.ensureVisible(fields.last);
      await t.enterText(fields.last, '  TWO WORDS  ');
      await t.pumpAndSettle();
      await f.tap(t, save);
      f.exactWrites(1);
      expect(jsonDecode(f.writes.single.body), {
        'blockedKeywords': ['first\nsecond', 'two words'],
      });
      final remove = find.byTooltip('Remove');
      await f.tap(t, remove.first);
      await f.tap(t, remove.first);
      await f.tap(t, save);
      f.exactWrites(2);
      expect(jsonDecode(f.writes.last.body), {'blockedKeywords': []});
    },
  );

  for (final bad in <Object>[
    FakeBackend.json(controls(who: 'FRIENDS'), 202),
    FakeBackend.json(controls(who: 'FRIENDS'), 206),
    {...controls(who: 'FRIENDS'), 'blockedKeywords': null},
    controls(who: 'FOLLOWERS'),
    FakeBackend.json({
      'error': {'code': 'DEPENDENCY_UNAVAILABLE'},
    }, 503),
  ]) {
    testWidgets(
      'unknown write receipt requires explicit current read without replay: ${bad.runtimeType} $bad',
      (t) async {
        final f = Fixture();
        await f.open(t);
        f.h.backend.on('PATCH', path, (_) => bad);
        await f.who(t, 'Friends');
        await f.tap(t, save);
        f.exactWrites(1);
        await f.tap(t, check);
        f.exactWrites(1);
        expect(f.reads, hasLength(3));
        expect(find.textContaining('Current settings differ'), findsOneWidget);
        expect(find.text('Comment settings saved.'), findsNothing);
      },
    );
  }

  for (final bad in <Object>[
    {'whoCanComment': 'EVERYONE', 'blockedKeywords': []},
    controls(hold: 'UNKNOWN'),
    controls(words: ['duplicate', 'duplicate']),
    FakeBackend.json(controls(), 202),
    http.Response(
      jsonEncode(controls()),
      200,
      headers: {'content-type': 'text/plain'},
    ),
  ]) {
    testWidgets(
      'unconfirmed initial read disables edits and retries only explicitly: $bad',
      (t) async {
        final f = Fixture();
        f.h.backend.on('GET', path, (_) => bad);
        await f.open(t);
        expect(find.byType(DropdownButtonFormField<String>), findsNothing);
        expect(
          find.text('Current comment controls could not be confirmed.'),
          findsOneWidget,
        );
        expect(f.reads, hasLength(1));
        f.h.backend.on('GET', path, (_) => controls());
        await t.tap(find.text('Try again'));
        await t.pumpAndSettle();
        expect(find.byType(DropdownButtonFormField<String>), findsWidgets);
        expect(f.reads, hasLength(2));
        f.exactWrites(0);
      },
    );
  }

  testWidgets(
    'route retirement while fresh selected baseline is held prevents dispatch',
    (t) async {
      final f = Fixture();
      await f.open(t);
      await f.who(t, 'Friends');
      final held = Completer<Object?>();
      f.h.backend.on('GET', path, (_) => held.future);
      await f.tap(t, save, settle: false);
      expect(f.reads, hasLength(2));
      GoRouter.of(t.element(find.byType(CommentControlsScreen))).pop();
      await t.pumpAndSettle();
      held.complete(controls());
      await t.pumpAndSettle();
      f.exactWrites(0);
    },
  );

  testWidgets('replacement owner retires held PATCH and old phrase state', (
    t,
  ) async {
    final f = Fixture(initial: controls(words: ['old synthetic phrase']));
    await f.open(t);
    await f.who(t, 'Friends');
    final held = Completer<Object?>();
    f.h.backend.on('PATCH', path, (_) => held.future);
    await f.tap(t, save, settle: false);
    f.exactWrites(1);
    f.h.backend.on(
      'GET',
      '/api/v1/users/me',
      (_) => {...viewerProfile, 'userId': 'other-fixture'},
    );
    await f.h.services.session.adoptSession(
      const TokenPair(
        accessToken: 'replacement',
        refreshToken: 'replacement-refresh',
      ),
    );
    await t.pumpAndSettle();
    held.complete(controls(who: 'FRIENDS', words: ['old synthetic phrase']));
    await t.pumpAndSettle();
    expect(find.text('old synthetic phrase'), findsNothing);
    expect(find.text('Comment settings saved.'), findsNothing);
    f.exactWrites(1);
  });

  testWidgets('Arabic RTL at 320x480 supports explicit save without overflow', (
    t,
  ) async {
    t.view.physicalSize = const Size(320, 480);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    final f = Fixture();
    await f.h.services.store.writeLocale('ar');
    await f.open(t);
    final context = t.element(find.byType(CommentControlsScreen));
    final words = L10n.of(context);
    expect(Directionality.of(context), TextDirection.rtl);
    await f.who(t, words.privacyScreenValueFriends);
    await f.tap(t, save);
    f.exactWrites(1);
    expect(t.takeException(), isNull);
    final list = find
        .descendant(
          of: find.byType(CommentControlsScreen),
          matching: find.byType(Scrollable),
        )
        .first;
    t.state<ScrollableState>(list).position.jumpTo(0);
    await t.pumpAndSettle();
    final review = find.byWidgetPredicate(
      (widget) =>
          widget is DropdownButtonFormField<String> &&
          widget.key is ValueKey<String> &&
          (widget.key! as ValueKey<String>).value.startsWith(
            'comment-controls-hold-',
          ),
    );
    await f.tap(t, review);
    await t.tap(find.text(words.commentControlsOutsideExtended).last);
    await t.pumpAndSettle();
    await f.tap(t, save);
    f.exactWrites(2);
    expect(jsonDecode(f.writes.last.body), {
      'holdForReviewFrom': 'FRIENDS_OF_FRIENDS',
    });
    expect(t.takeException(), isNull);
  });
  testWidgets(
    'review audience selection carries exact trusted enum, no legacy duplicate option after explicit change',
    (t) async {
      final f = Fixture(initial: controls(hold: 'EVERYONE'));
      await f.open(t);
      final picker = find.byType(DropdownButtonFormField<String>).last;
      await f.tap(t, picker);
      await t.tap(
        find.text('Hold comments from people who aren’t your friends').last,
      );
      await t.pumpAndSettle();
      await f.tap(t, save);
      f.exactWrites(1);
      expect(jsonDecode(f.writes.single.body), {
        'holdForReviewFrom': 'FRIENDS',
      });
      await f.tap(t, picker);
      expect(
        find.text('Don’t hold by audience (existing setting)'),
        findsNothing,
      );
      expect(find.text('Don’t hold by audience'), findsOneWidget);
    },
  );

  testWidgets(
    'Unicode normalization not independently comparable requires readback, no guessed success',
    (t) async {
      final f = Fixture();
      await f.open(t);
      await f.tap(t, add);
      final field = find.byType(TextFormField);
      await t.ensureVisible(field);
      await t.enterText(field, 'İ');
      await t.pumpAndSettle();
      f.h.backend.on('PATCH', path, (_) {
        f.current = controls(words: ['i\u0307']);
        return f.current;
      });
      await f.tap(t, save);
      f.exactWrites(1);
      expect(jsonDecode(f.writes.single.body), {
        'blockedKeywords': ['İ'],
      });
      expect(find.text('Comment settings saved.'), findsNothing);
      await f.tap(t, check);
      expect(find.text('i\u0307'), findsOneWidget);
      expect(find.textContaining('Current settings differ'), findsOneWidget);
      await f.tap(t, find.byKey(const Key('comment-controls-discard')));
      f.exactWrites(1);
      expect(
        t.widget<TextFormField>(find.byType(TextFormField)).initialValue,
        'i\u0307',
      );
    },
  );

  testWidgets(
    'lost write receipt readback equal to requested retires dirty draft without replay',
    (t) async {
      final f = Fixture();
      await f.open(t);
      f.h.backend.on('PATCH', path, (_) {
        f.current = controls(who: 'FRIENDS');
        return FakeBackend.json({
          'error': {'code': 'DEPENDENCY_UNAVAILABLE'},
        }, 503);
      });
      await f.who(t, 'Friends');
      await f.tap(t, save);
      f.exactWrites(1);
      await f.tap(t, check);
      expect(f.reads, hasLength(3));
      expect(t.widget<FilledButton>(save).onPressed, isNull);
      expect(find.text('Comment settings saved.'), findsNothing);
      f.exactWrites(1);
    },
  );

  testWidgets(
    'same-owner credential renewal retires held preflight and requires fresh explicit review',
    (t) async {
      final f = Fixture();
      await f.open(t);
      await f.who(t, 'Friends');
      final held = Completer<Object?>();
      f.h.backend.on('GET', path, (_) => held.future);
      await f.tap(t, save, settle: false);
      expect(f.reads, hasLength(2));
      final generation = f.h.services.api.sessionGeneration;
      var reads = 0;
      const ordinary = '/api/v1/notifications/unread-count';
      f.h.backend
        ..on(
          'GET',
          ordinary,
          (_) => ++reads == 1
              ? FakeBackend.json({
                  'error': {'code': 'UNAUTHORIZED'},
                }, 401)
              : {'count': 1},
        )
        ..on(
          'POST',
          '/api/v1/auth/refresh',
          (_) => {
            'accessToken': 'renewed-fixture',
            'refreshToken': 'renewed-refresh',
          },
        );
      await f.h.services.api.get(ordinary);
      expect(f.h.services.api.sessionGeneration, generation);
      await t.pumpAndSettle();
      held.complete(controls());
      await t.pumpAndSettle();
      expect(f.writes, isEmpty);
      expect(f.reads, hasLength(2));
      f.h.backend.on('GET', path, (_) => controls());
      await f.tap(t, check);
      expect(f.reads, hasLength(3));
      expect(f.writes, isEmpty);
      expect(t.widget<FilledButton>(save).onPressed, isNotNull);
      await f.tap(t, save);
      expect(f.writes, hasLength(1));
      expect(jsonDecode(f.writes.single.body), {'whoCanComment': 'FRIENDS'});
    },
  );
  testWidgets(
    'fresh selected value already matches the draft: no PATCH or saved claim',
    (t) async {
      final f = Fixture();
      await f.open(t);
      await f.who(t, 'Friends');
      f.current = controls(who: 'FRIENDS');
      await f.tap(t, save);
      f.exactWrites(0);
      expect(f.reads, hasLength(2));
      expect(t.widget<FilledButton>(save).onPressed, isNull);
      expect(find.text('Comment settings saved.'), findsNothing);
      expect(find.textContaining('Current settings differ'), findsNothing);
    },
  );
}
