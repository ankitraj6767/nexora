import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/system_share.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/post_detail_screen.dart';
import 'package:nexora_mobile/src/features/messages/conversation_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/router.dart';
import 'package:nexora_mobile/src/services/services.dart';
import 'package:nexora_mobile/src/theme/theme.dart';
import 'package:nexora_mobile/src/widgets/reaction_bar.dart';

import 'support/harness.dart';

const owner = '11111111-1111-4111-8111-111111111111';
const postId = '22222222-2222-4222-8222-222222222222';
const convo = '33333333-3333-4333-8333-333333333333';
const other = '44444444-4444-4444-8444-444444444444';
const messageId = '55555555-5555-4555-8555-555555555555';
const path = '/api/v1/conversations/$convo';

class Fixture {
  final h = TestHarness();
  final writes = <Map<String, dynamic>>[];
  bool blocked = false, malformed = false;
  Completer<Object?>? held;
  Map<String, Object?> target({bool readOnly = false}) => {
    'id': convo,
    'type': 'DIRECT',
    'ownRole': 'MEMBER',
    'readOnly': readOnly,
    'participants': [
      {'userId': owner, 'handle': 'me', 'left': false},
      {
        'userId': other,
        'handle': 'recipient',
        'displayName': 'Recipient',
        'left': false,
      },
    ],
  };

  Fixture() {
    h.backend
      ..on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': owner},
      )
      ..on(
        'GET',
        '/api/v1/posts/$postId',
        (_) => {
          'id': postId,
          'authorId': other,
          'body': 'Synthetic protected body',
          'audience': 'FRIENDS',
          'allowReshare': false,
          'kind': 'POST',
          'state': 'PUBLISHED',
          'isOwn': false,
          'canReply': true,
        },
      )
      ..on('GET', '/api/v1/posts/$postId/comments', (_) => <Object>[])
      ..on(
        'GET',
        '$path/messages/page',
        (_) => {'items': [], 'nextCursor': null, 'totalCount': null},
      )
      ..on('POST', '$path/read', (_) => const <String, Object?>{})
      ..on(
        'GET',
        '/api/v1/conversations/page',
        (_) => {
          'items': [target()],
          'nextCursor': null,
          'totalCount': null,
        },
      )
      ..on('GET', path, (_) => held?.future ?? target(readOnly: blocked))
      ..on('POST', '$path/messages', (req) {
        final body = jsonDecode(req.body) as Map<String, dynamic>;
        writes.add(body);
        return FakeBackend.json({
          'message': {
            'id': messageId,
            'conversationId': convo,
            'senderId': owner,
            'clientId': body['clientId'],
            'kind': malformed ? 'IMAGE' : 'TEXT',
            'body': body['body'],
            'sentAt': '2026-12-31T00:00:00Z',
            'deletedForEveryone': false,
            'editedFlag': false,
            'fromBlockedAccount': false,
            'pendingReview': false,
            'forwarded': false,
            'media': [],
            'attachments': [],
          },
          'delivered': false,
        }, 201);
      });
  }

  Future<void> open(
    WidgetTester t, {
    Locale locale = const Locale('en'),
  }) async {
    await h.boot();
    final router = buildRouter(h.services);
    addTearDown(router.dispose);
    router.go('/p/$postId');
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
    expect(find.byType(PostDetailScreen), findsOneWidget);
  }

  Future<void> choose(
    WidgetTester t, {
    Locale locale = const Locale('en'),
  }) async {
    final l10n = await L10n.delegate.load(locale);
    await t.tap(
      find.byWidgetPredicate(
        (w) => w is ActionButton && w.semanticLabel == l10n.actionShare,
      ),
    );
    await t.pumpAndSettle();
    await t.ensureVisible(find.text(l10n.postMessageShareTitle));
    await t.tap(find.text(l10n.postMessageShareTitle));
    await t.pumpAndSettle();
    expect(find.text('Recipient'), findsOneWidget);
  }

  Future<void> selectAndSend(WidgetTester t) async {
    await t.tap(find.byKey(const Key('post-message-share-$convo')));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('post-message-share-send')));
    await t.pump();
  }
}

void main() {
  testWidgets('share only the link to explicitly selected conversation', (
    t,
  ) async {
    final f = Fixture();
    await f.open(t);
    await f.choose(t);
    expect(f.writes, isEmpty);
    expect(
      t
          .widget<FilledButton>(
            find.byKey(const Key('post-message-share-send')),
          )
          .onPressed,
      isNull,
    );
    await f.selectAndSend(t);
    await t.pumpAndSettle();
    expect(f.writes, hasLength(1));
    expect(f.writes.single.keys, unorderedEquals(['clientId', 'body']));
    expect(f.writes.single['body'], postWebUri(postId).toString());
    expect(find.text((await english()).postMessageShareSent), findsOneWidget);
    expect(f.h.services.outbox.failedMessagesFor(convo), isEmpty);
  });

  testWidgets('newly read-only target refuses without dispatch', (t) async {
    final f = Fixture()..blocked = true;
    await f.open(t);
    await f.choose(t);
    await f.selectAndSend(t);
    await t.pumpAndSettle();
    expect(f.writes, isEmpty);
    expect(
      find.text((await english()).postMessageShareUnavailable),
      findsOneWidget,
    );
  });

  testWidgets(
    'unconfirmed receipt keeps durable review and prevents a new key',
    (t) async {
      final f = Fixture()..malformed = true;
      await f.open(t);
      await f.choose(t);
      await f.selectAndSend(t);
      await t.pumpAndSettle();
      expect(f.writes, hasLength(1));
      expect(
        find.text((await english()).messagesDocumentSendReview),
        findsOneWidget,
      );
      final marker = f.h.services.outbox.failedMessagesFor(convo).single;
      expect(marker.key, f.writes.single['clientId']);
      expect(f.h.services.outbox.canConsiderManualReplay(marker), false);
      await t.tap(find.text((await english()).actionClose));
      await t.pumpAndSettle();
      await f.choose(t);
      await f.selectAndSend(t);
      await t.pumpAndSettle();
      expect(f.writes, hasLength(1));
      expect(
        find.text((await english()).messagesDocumentSendReview),
        findsOneWidget,
      );
      await t.tap(find.text((await english()).messagesReviewConversation));
      await t.pumpAndSettle();
      expect(find.byType(ConversationScreen), findsOneWidget);
      expect(f.writes, hasLength(1));
    },
  );

  testWidgets('retired owner while target receipt is held never sends', (
    t,
  ) async {
    final f = Fixture();
    await f.open(t);
    await f.choose(t);
    f.held = Completer<Object?>();
    await f.selectAndSend(t);
    f.h.backend.on(
      'GET',
      '/api/v1/users/me',
      (_) => {...viewerProfile, 'userId': other},
    );
    await f.h.services.session.adoptSession(
      const TokenPair(accessToken: 'new-access', refreshToken: 'new-refresh'),
    );
    f.held!.complete(f.target());
    await t.pumpAndSettle();
    expect(f.writes, isEmpty);
    expect(
      find.descendant(
        of: find.byType(BottomSheet),
        matching: find.text(
          (await english()).deleteAccountScreenSessionChanged,
        ),
      ),
      findsOneWidget,
      reason: 'the visible picker retires independently of the underlying post',
    );
    expect(find.text('Recipient'), findsNothing);
    expect(find.byKey(const Key('post-message-share-send')), findsNothing);
  });
  testWidgets('small Arabic share menu and sender remain scrollable', (
    t,
  ) async {
    t.view.physicalSize = const Size(320, 480);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    final f = Fixture();
    const ar = Locale('ar');
    await f.open(t, locale: ar);
    await f.choose(t, locale: ar);
    final l = await L10n.delegate.load(ar);
    expect(
      Directionality.of(t.element(find.text(l.postMessageShareRecent))),
      TextDirection.rtl,
    );
    final row = find.byKey(const Key('post-message-share-$convo'));
    await t.ensureVisible(row);
    await t.tap(row);
    await t.pumpAndSettle();
    final send = find.byKey(const Key('post-message-share-send'));
    await t.ensureVisible(send);
    await t.tap(send);
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
    expect(f.writes, hasLength(1));
    expect(find.text(l.postMessageShareSent), findsOneWidget);
  });
}
