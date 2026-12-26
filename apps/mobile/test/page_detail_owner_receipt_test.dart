import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/system_share.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/pages/page_detail_screen.dart';
import 'package:nexora_mobile/src/util/external_links.dart';

import 'support/harness.dart';

const id = '00000000-0000-4000-8000-000000000841';
const otherId = '00000000-0000-4000-8000-000000000842';
const requestId = '00000000-0000-4000-8000-000000000843';
const postId = '00000000-0000-4000-8000-000000000844';
const path = '/api/v1/pages/$id';
const legacyTimeline = '/api/v1/posts/page/$id';
const timeline = '/api/v1/posts/page/$id/page';
Map<String, Object?> timelinePage(List<Object?> items, {String? next}) => {
  'items': items,
  'nextCursor': next,
  'totalCount': null,
};
const link = 'https://example.invalid/old-fixture';
const changed = 'https://example.invalid/new-fixture';
const evidence = 'https://example.invalid/synthetic-evidence';
const contact = '+12345678901';

Map<String, Object?> page({
  String target = id,
  String name = 'Synthetic page',
  String state = 'PUBLISHED',
  String? role = 'ADMIN',
  bool follows = false,
  int followers = 1,
  String? cta = link,
  String? phone = contact,
}) => {
  'id': target,
  'slug': 'synthetic-page',
  'name': name,
  'category': 'Business',
  'ownerUserId': 'u-me',
  'state': state,
  'verified': false,
  'followerCount': followers,
  'viewerRole': role,
  'viewerFollows': follows,
  'canPublish': state == 'PUBLISHED' && (role == 'ADMIN' || role == 'EDITOR'),
  'createdAt': '2026-12-12T09:00:00Z',
  'ctaType': cta == null ? null : 'LEARN_MORE',
  'ctaUrl': cta,
  'contactPhone': phone,
};
Map<String, Object?> verification({
  String owner = 'u-me',
  String target = id,
  String state = 'PENDING',
}) => {
  'id': requestId,
  'pageId': target,
  'requestedBy': owner,
  'state': state,
  'createdAt': '2026-12-12T09:00:00Z',
  'decidedAt': state == 'PENDING' ? null : '2026-12-13T09:00:00Z',
};
Map<String, Object?> post(String body, {String target = id}) => {
  'id': postId,
  'authorPage': {
    'pageId': target,
    'slug': 'synthetic-page',
    'name': 'Synthetic page',
    'verified': false,
  },
  'authorId': null,
  'communityId': null,
  'body': body,
  'audience': 'PUBLIC',
  'state': 'PUBLISHED',
  'kind': 'POST',
  'pendingApproval': false,
  'isOwn': false,
  'viewerBookmarked': false,
  'canReply': true,
  'allowReshare': true,
  'media': <Object>[],
  'createdAt': '2026-12-12T09:00:00Z',
  'reactionCount': 0,
  'commentCount': 0,
  'shareCount': 0,
};

Future<TestHarness> fixture({Map<String, Object?>? current}) async {
  final h = TestHarness();
  h.backend
    ..on('GET', path, (_) => current ?? page())
    ..on('GET', timeline, (_) => timelinePage(<Object>[]))
    ..on('GET', '$path/verification', (_) => <Object>[]);
  await h.boot();
  return h;
}

Future<void> replace(TestHarness h) async {
  h.backend
    ..on(
      'GET',
      '/api/v1/users/me',
      (_) => {...viewerProfile, 'userId': 'replacement-page-owner'},
    )
    ..on(
      'GET',
      path,
      (_) => page(
        name: 'Replacement current page',
        role: null,
        cta: null,
        phone: null,
      ),
    );
  await h.services.session.adoptSession(
    const TokenPair(
      accessToken: 'replacement-page',
      refreshToken: 'new-refresh',
    ),
  );
}

void main() {
  test(
    'exact PageView200 state and desired follow/unfollow; actual evidence array and pending receipt201',
    () async {
      final h = await fixture();
      final service = h.services.pages;
      expect((await service.byIdExact(id)).isPublished, isTrue);
      h.backend.on(
        'GET',
        path,
        (_) => {...page(), 'ctaType': 'UNKNOWN_FUTURE_TYPE'},
      );
      expect((await service.byIdExact(id)).hasCta, isFalse);
      h.backend.on('POST', '$path/state', (r) {
        expect(jsonDecode(r.body), {'state': 'PUBLISHED'});
        return page();
      });
      expect((await service.setState(id, 'PUBLISHED')).isPublished, isTrue);
      h.backend.on('POST', '$path/state', (_) => page(state: 'DRAFT'));
      await expectLater(service.setState(id, 'PUBLISHED'), throwsA(anything));
      h.backend.on(
        'POST',
        '$path/followers',
        (_) => page(follows: true, followers: 7),
      );
      expect((await service.follow(id)).followerCount, 7);
      h.backend.on(
        'DELETE',
        '$path/followers',
        (_) => page(follows: false, followers: 2),
      );
      expect((await service.unfollow(id)).viewerFollows, isFalse);
      h.backend.on('POST', '$path/followers', (_) => page(follows: false));
      await expectLater(service.follow(id), throwsA(anything));
      h.backend.on('POST', '$path/verification', (r) {
        expect(jsonDecode(r.body), {
          'evidence': [evidence],
        });
        return FakeBackend.json(verification(), 201);
      });
      expect(
        (await service.requestVerification(
          id,
          owner: 'u-me',
          evidence: [evidence],
        )).isPending,
        isTrue,
      );
      h.backend.on(
        'POST',
        '$path/verification',
        (_) => FakeBackend.json(verification(owner: 'different-owner'), 201),
      );
      await expectLater(
        service.requestVerification(id, owner: 'u-me', evidence: [evidence]),
        throwsA(anything),
      );
      h.backend.on('GET', '$path/verification', (_) => [verification()]);
      expect((await service.verificationHistory(id)).single.isPending, isTrue);
      h.backend.on('GET', '$path/verification', (_) => {'items': []});
      await expectLater(service.verificationHistory(id), throwsA(anything));
    },
  );

  test(
    'page timeline exact bounded author page identity, never guessed before',
    () async {
      final h = await fixture();
      h.backend.on('GET', legacyTimeline, (r) {
        expect(r.url.queryParameters, {'limit': '20'});
        return [post('Current page post')];
      });
      expect((await h.services.posts.byPage(id)).single.authorPage?.pageId, id);
      h.backend.on(
        'GET',
        legacyTimeline,
        (_) => [post('Wrong page', target: otherId)],
      );
      await expectLater(h.services.posts.byPage(id), throwsA(anything));
      h.backend.on(
        'GET',
        legacyTimeline,
        (_) => {'items': [], 'nextCursor': null},
      );
      await expectLater(h.services.posts.byPage(id), throwsA(anything));
    },
  );

  testWidgets(
    'exact published receipt remains shown if independent timeline read fails',
    (t) async {
      final h = await fixture(current: page(state: 'DRAFT'));
      final l = await english();
      expect(h.backend.calls('GET', timeline), isEmpty);
      h.backend
        ..on('POST', '$path/state', (_) => page())
        ..on('GET', timeline, (_) => http.Response('fixture error', 503));
      await pumpScreen(t, h, const PageDetailScreen(pageId: id));
      await t.pumpAndSettle();
      expect(h.backend.calls('GET', timeline), isEmpty);
      await t.tap(find.text(l.pageDetailPublish));
      await t.pumpAndSettle();
      expect(find.text(l.pageDetailPublished), findsOneWidget);
      expect(find.text(l.pageDetailDraftNotice), findsNothing);
      expect(find.text(l.pageDetailNoPostsTitle), findsNothing);
      expect(h.backend.calls('GET', timeline), hasLength(1));
    },
  );

  testWidgets(
    'wrong publication receipt no Published claim, deliberate current read only',
    (t) async {
      final h = await fixture(current: page(state: 'DRAFT'));
      final l = await english();
      h.backend.on('POST', '$path/state', (_) => page(state: 'DRAFT'));
      await pumpScreen(t, h, const PageDetailScreen(pageId: id));
      await t.pumpAndSettle();
      await t.tap(find.text(l.pageDetailPublish));
      await t.pumpAndSettle();
      expect(find.text(l.pageDetailPublished), findsNothing);
      expect(find.text(l.pageDetailReviewTitle), findsOneWidget);
      h.backend.on('GET', path, (_) => page());
      await t.tap(find.text(l.pageDetailRefresh));
      await t.pumpAndSettle();
      expect(find.text(l.pageDetailPublished), findsNothing);
      expect(find.text(l.pageDetailDraftNotice), findsNothing);
      expect(h.backend.calls('POST', '$path/state'), hasLength(1));
    },
  );

  testWidgets(
    'following uses actual desired PageView receipt and absolute count',
    (t) async {
      final h = await fixture(current: page(role: null));
      final l = await english();
      h.backend
        ..on(
          'POST',
          '$path/followers',
          (_) => page(role: null, follows: true, followers: 7),
        )
        ..on(
          'DELETE',
          '$path/followers',
          (_) => page(role: null, follows: false, followers: 2),
        );
      await pumpScreen(t, h, const PageDetailScreen(pageId: id));
      await t.pumpAndSettle();
      await t.tap(find.widgetWithText(FilledButton, l.actionFollow));
      await t.pumpAndSettle();
      expect(
        find.widgetWithText(OutlinedButton, l.actionFollowing),
        findsOneWidget,
      );
      expect(
        find.textContaining(l.pageDetailFollowerCount(7, '7')),
        findsOneWidget,
      );
      await t.tap(find.widgetWithText(OutlinedButton, l.actionFollowing));
      await t.pumpAndSettle();
      expect(find.widgetWithText(FilledButton, l.actionFollow), findsOneWidget);
      expect(
        find.textContaining(l.pageDetailFollowerCount(2, '2')),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'verification sends actual evidence list and shows pending not badge',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend.on('POST', '$path/verification', (r) {
        expect(jsonDecode(r.body), {
          'evidence': [evidence],
        });
        return FakeBackend.json(verification(), 201);
      });
      await pumpScreen(t, h, const PageDetailScreen(pageId: id));
      await t.pumpAndSettle();
      final request = find.text(l.pageDetailRequestVerification);
      await t.ensureVisible(request);
      await t.tap(request);
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField), evidence);
      await t.pump();
      await t.tap(find.widgetWithText(TextButton, l.actionSend));
      await t.pumpAndSettle();
      expect(find.text(l.pageVerificationPending), findsOneWidget);
      expect(find.text(l.pageDetailVerificationSent), findsOneWidget);
      expect(find.byIcon(Icons.verified), findsNothing);
      expect(h.backend.calls('POST', '$path/verification'), hasLength(1));
    },
  );

  testWidgets(
    'ambiguous verification only refreshes actual history, no second send or fake request sent',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend.on(
        'POST',
        '$path/verification',
        (_) => FakeBackend.json(verification(owner: 'wrong-owner'), 201),
      );
      await pumpScreen(t, h, const PageDetailScreen(pageId: id));
      await t.pumpAndSettle();
      final request = find.text(l.pageDetailRequestVerification);
      await t.ensureVisible(request);
      await t.tap(request);
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField), evidence);
      await t.pump();
      await t.tap(find.widgetWithText(TextButton, l.actionSend));
      await t.pumpAndSettle();
      expect(find.text(l.pageVerificationUnconfirmed), findsOneWidget);
      expect(find.text(l.pageDetailVerificationSent), findsNothing);
      h.backend.on('GET', '$path/verification', (_) => [verification()]);
      await t.tap(find.text(l.pageVerificationRefresh));
      await t.pumpAndSettle();
      expect(find.text(l.pageVerificationPending), findsOneWidget);
      expect(h.backend.calls('POST', '$path/verification'), hasLength(1));
    },
  );

  testWidgets(
    'CTA changed fresh exact value cannot be copied under old label; explicit next choice copies correct mock value',
    (t) async {
      final h = await fixture(current: page(role: null));
      final l = await english();
      final copied = <Object?>[];
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') copied.add(call.arguments);
        return null;
      });
      addTearDown(
        () => messenger.setMockMethodCallHandler(SystemChannels.platform, null),
      );
      await pumpScreen(t, h, const PageDetailScreen(pageId: id));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('page-cta')));
      await t.pumpAndSettle();
      expect(find.text(link), findsOneWidget);
      h.backend.on('GET', path, (_) => page(role: null, cta: changed));
      await t.tap(find.byKey(const Key('page-cta-copy')));
      await t.pumpAndSettle();
      expect(copied, isEmpty);
      // Allow the previous changed-value notice to finish before the next deliberate action.
      await t.pump(const Duration(seconds: 5));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('page-cta')));
      await t.pumpAndSettle();
      expect(find.text(changed), findsOneWidget);
      await t.tap(find.byKey(const Key('page-cta-copy')));
      await t.pumpAndSettle();
      expect(copied, [
        {'text': changed},
      ]);
      expect(find.text(l.pageDetailLinkCopied), findsOneWidget);
    },
  );

  testWidgets(
    'old owner CTA sheet retires contact value and no external/copy/share action',
    (t) async {
      final h = await fixture();
      final copied = <Object?>[], opened = <Uri>[], shared = <Uri>[];
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') copied.add(call.arguments);
        return null;
      });
      final oldLauncher = ExternalLinks.launcher,
          oldShare = SystemShare.shareUri;
      ExternalLinks.launcher = (uri) async {
        opened.add(uri);
        return true;
      };
      SystemShare.shareUri = (uri, {subject, origin}) async {
        shared.add(uri);
        return SystemShareOutcome.shared;
      };
      addTearDown(() {
        messenger.setMockMethodCallHandler(SystemChannels.platform, null);
        ExternalLinks.launcher = oldLauncher;
        SystemShare.shareUri = oldShare;
      });
      await pumpScreen(t, h, const PageDetailScreen(pageId: id));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('page-cta')));
      await t.pumpAndSettle();
      expect(find.text(link), findsOneWidget);
      await replace(h);
      await t.pumpAndSettle();
      expect(find.text(link), findsNothing);
      expect(find.byKey(const Key('page-cta-open')), findsNothing);
      expect(find.byKey(const Key('page-cta-copy')), findsNothing);
      expect(find.byKey(const Key('page-cta-share')), findsNothing);
      expect(copied, isEmpty);
      expect(opened, isEmpty);
      expect(shared, isEmpty);
    },
  );

  testWidgets(
    'old draft timeline/contact projection retires across owner with late response',
    (t) async {
      final h = await fixture();
      final held = Completer<Object?>();
      h.backend.on('GET', timeline, (_) => held.future);
      await pumpScreen(t, h, const PageDetailScreen(pageId: id));
      await t.pump();
      h.backend.on('GET', timeline, (_) => timelinePage(<Object>[]));
      await replace(h);
      await t.pumpAndSettle();
      held.complete(timelinePage([post('Old private page timeline fixture')]));
      await t.pumpAndSettle();
      expect(find.text('Replacement current page'), findsWidgets);
      expect(find.text('Old private page timeline fixture'), findsNothing);
      expect(find.text(contact), findsNothing);
    },
  );

  testWidgets(
    'old contact editor is retired and cannot submit replacement credentials',
    (t) async {
      final h = await fixture();
      await pumpScreen(t, h, const PageDetailScreen(pageId: id));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('page-edit-contact')));
      await t.pumpAndSettle();
      expect(find.text(contact), findsWidgets);
      await replace(h);
      await t.pumpAndSettle();
      expect(find.text(contact), findsNothing);
      expect(find.byType(TextFormField), findsNothing);
      expect(h.backend.calls('PATCH', path), isEmpty);
    },
  );
}
