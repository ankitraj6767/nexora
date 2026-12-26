import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/features/home/composer_screen.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';

import 'support/harness.dart';

const _draftKey = 'nx_composer_draft';
const _normalBody = 'Fictional separate ordinary draft';
const _ordinaryDraft =
    '{"viewerId":"u-me","data":{"audience":"PRIVATE","body":"Fictional separate ordinary draft"}}';
const _contextualBody = 'Fictional text for only this editor';
const _posts = '/api/v1/posts';
const _communityId = 'f833ff47-4ffe-4f90-9ee7-000000000002';
const _quoteId = 'f833ff47-4ffe-4f90-9ee7-000000000003';
const _createdId = 'f833ff47-4ffe-4f90-9ee7-000000000004';
const _community = <String, dynamic>{
  'communityId': _communityId,
  'communityName': 'Synthetic discussion group',
};
const _quote = <String, dynamic>{'quotePostId': _quoteId};

Map<String, String> _storage({bool withDraft = true}) => {
  'nx_access_token': 'synthetic-compose-access',
  'nx_refresh_token': 'synthetic-compose-refresh',
  if (withDraft) _draftKey: _ordinaryDraft,
};

Future<String?> _open(WidgetTester tester, {Map<String, dynamic>? extra}) =>
    GoRouter.of(
      tester.element(find.byType(HomeShell)),
    ).push<String>('/compose', extra: extra);

Finder _body() => find.descendant(
  of: find.byType(ComposerScreen),
  matching: find.byType(TextField),
);

String? _input(WidgetTester tester) =>
    tester.widget<TextField>(_body()).controller?.text;

Finder _sheetText(String label) =>
    find.descendant(of: find.byType(BottomSheet), matching: find.text(label));

void main() {
  for (final quote in [true, false]) {
    testWidgets(
      'context-only text never overwrites the ordinary draft: quote=$quote',
      (tester) async {
        final h = TestHarness(storage: _storage());
        await bootApp(tester, h);
        final closed = _open(tester, extra: quote ? _quote : _community);
        await tester.pumpAndSettle();
        expect(_input(tester), isEmpty);
        await tester.enterText(_body(), _contextualBody);
        await tester.pump(const Duration(milliseconds: 650));
        await tester.pumpAndSettle();
        expect(h.storage[_draftKey], _ordinaryDraft);
        final words = await english();

        // Both ordinary exit paths must lead to the same honest choices.
        if (quote) {
          await tester.tap(find.byTooltip(words.actionClose));
        } else {
          await tester.binding.handlePopRoute();
        }
        await tester.pumpAndSettle();
        expect(_sheetText(words.composerKeepDraft), findsNothing);
        expect(_sheetText(words.actionCancel), findsOneWidget);
        await tester.tap(_sheetText(words.actionCancel));
        await tester.pumpAndSettle();
        expect(_input(tester), _contextualBody);
        expect(h.storage[_draftKey], _ordinaryDraft);

        await tester.tap(find.byTooltip(words.actionClose));
        await tester.pumpAndSettle();
        expect(_sheetText(words.composerDiscard), findsOneWidget);
        await tester.tap(_sheetText(words.composerDiscard));
        await tester.pumpAndSettle();
        expect(await closed, isNull);
        expect(h.storage[_draftKey], _ordinaryDraft);
        expect(h.backend.calls('POST', _posts), isEmpty);

        _open(tester);
        await tester.pumpAndSettle();
        expect(_input(tester), _normalBody);
        expect(find.text(_contextualBody), findsNothing);
      },
    );
  }

  for (final queued in [true, false]) {
    testWidgets(
      'existing community submission leaves the ordinary draft alone: queued=$queued',
      (tester) async {
        final h = TestHarness(storage: _storage());
        h.backend.on(
          'POST',
          _posts,
          (_) => FakeBackend.json({
            'id': _createdId,
            'body': _contextualBody,
            'authorId': 'u-me',
            'communityId': _communityId,
            'state': 'PUBLISHED', 'pendingApproval': false,
            'audience': 'PUBLIC',
            'isOwn': true,
          }, 201),
        );
        await bootApp(tester, h);
        final result = _open(tester, extra: _community);
        await tester.pumpAndSettle();
        if (queued) h.services.network.reportDevice(false);
        h.backend.offline = queued;
        final words = await english();
        await tester.enterText(_body(), _contextualBody);
        await tester.pump();
        await tester.tap(find.widgetWithText(FilledButton, words.actionPost));
        await tester.pumpAndSettle();
        expect(await result, queued ? isNull : _createdId);
        expect(h.storage[_draftKey], _ordinaryDraft);
        final requests = h.backend.calls('POST', _posts);
        expect(requests, hasLength(queued ? 0 : 1));
        if (!queued) {
          expect(jsonDecode(requests.single.body), {
          'body': _contextualBody,
          'audience': 'PUBLIC',
          'communityId': _communityId,
          'replySettings': 'EVERYONE',
          });
        }
        if (queued) {
          final entry = h.services.outbox.entries.single;
          expect(entry.body, _contextualBody);
          expect(entry.communityId, _communityId);
          expect(entry.audience, 'PUBLIC');
          expect(entry.replySettings, 'EVERYONE');
        } else {
          expect(h.services.outbox.entries, isEmpty);
        }
      },
    );
  }

  testWidgets('page composer never restores, overwrites or publishes ordinary private draft', (tester) async {
    final h = TestHarness(storage: _storage());
    const pageId = 'f833ff47-4ffe-4f90-9ee7-000000000007';
    const page = <String, dynamic>{'authorPageId': pageId, 'authorPageName': 'Synthetic public page'};
    h.backend.on('POST', _posts, (_) => FakeBackend.json({
      'id': _createdId, 'body': _contextualBody, 'authorId': null,
      'authorPage': {'pageId': pageId, 'slug':'synthetic-page','name':'Synthetic public page','verified':false},
      'state': 'PUBLISHED', 'pendingApproval':false, 'audience': 'PUBLIC', 'isOwn': true,
    }, 201));
    await bootApp(tester, h);
    final closed = _open(tester, extra: page);
    await tester.pumpAndSettle();
    expect(_input(tester), isEmpty);
    expect(find.text(_normalBody), findsNothing);
    await tester.enterText(_body(), _contextualBody);
    await tester.pump(const Duration(milliseconds: 650));
    await tester.pumpAndSettle();
    expect(h.storage[_draftKey], _ordinaryDraft);
    final words = await english();
    await tester.tap(find.byTooltip(words.actionClose));
    await tester.pumpAndSettle();
    expect(_sheetText(words.composerKeepDraft), findsNothing);
    await tester.tap(_sheetText(words.actionCancel));
    await tester.pumpAndSettle();
    expect(_input(tester), _contextualBody);
    await tester.tap(find.widgetWithText(FilledButton, words.actionPost));
    await tester.pumpAndSettle();
    expect(await closed, _createdId);
    final request = h.backend.calls('POST', _posts).single;
    expect(jsonDecode(request.body), {
      'body': _contextualBody, 'authorPageId': pageId, 'replySettings': 'EVERYONE',
    });
    expect(h.storage[_draftKey], _ordinaryDraft);
    _open(tester);
    await tester.pumpAndSettle();
    expect(_input(tester), _normalBody);
  });

  testWidgets('ordinary autosave and Keep still restore the ordinary draft', (
    tester,
  ) async {
    final h = TestHarness(storage: _storage(withDraft: false));
    await bootApp(tester, h);
    final closed = _open(tester);
    await tester.pumpAndSettle();
    expect(_input(tester), isEmpty);
    final words = await english();
    await tester.enterText(_body(), _normalBody);
    await tester.pump(const Duration(milliseconds: 650));
    await tester.pumpAndSettle();
    expect(jsonDecode(h.storage[_draftKey]!)['data']['body'], _normalBody);

    await tester.tap(find.byTooltip(words.actionClose));
    await tester.pumpAndSettle();
    expect(_sheetText(words.composerKeepDraft), findsOneWidget);
    await tester.tap(_sheetText(words.composerKeepDraft));
    await tester.pumpAndSettle();
    expect(await closed, isNull);
    _open(tester);
    await tester.pumpAndSettle();
    expect(_input(tester), _normalBody);
    expect(h.backend.calls('POST', _posts), isEmpty);
  });
}
