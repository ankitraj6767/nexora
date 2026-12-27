import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/events/event_detail_screen.dart';

import 'event_detail_owner_receipt_test.dart' as detail;
import 'event_cohost_owner_scope_test.dart' as cohost;
import 'support/harness.dart';

const invitePath = '${detail.path}/invites';
const suggest = '/api/v1/search/users/suggest';
const invitee = cohost.target;
Map<String, Object?> person({
  String id = invitee,
  String title = 'Visible invite candidate',
}) => {
  'type': 'USER',
  'id': id,
  'title': title,
  'handle': 'invite-fixture',
  'verified': false,
  'matchedTerms': ['invite'],
  'popularity': 0,
};
Map<String, Object?> suggestions(List<Object?> rows, {bool degraded = false}) =>
    {'results': rows, 'hasMore': false, 'degraded': degraded};
Map<String, Object?> receipt({bool sent = true}) => {
  'invited': sent ? [invitee] : <String>[],
  'skipped': sent ? 0 : 1,
};
Future<TestHarness> fixture({Map<String, Object?>? event}) async {
  final h = await detail.fixture(current: event ?? cohost.event());
  h.backend.on('GET', suggest, (_) => suggestions([person()]));
  return h;
}

Future<void> open(WidgetTester t, TestHarness h) async {
  await pumpScreen(t, h, const EventDetailScreen(eventId: detail.id));
  await t.pumpAndSettle();
}

Future<void> choose(WidgetTester t, {String query = 'invite'}) async {
  final button = find.byKey(const Key('event-invite'));
  await t.ensureVisible(button);
  await t.tap(button);
  await t.pumpAndSettle();
  final input = find.descendant(
    of: find.byType(BottomSheet),
    matching: find.byType(TextField),
  );
  await t.enterText(input, query);
  await t.pump(const Duration(milliseconds: 350));
  await t.pumpAndSettle();
  await t.tap(find.text('Visible invite candidate'));
  await t.pumpAndSettle();
}

void main() {
  test(
    'strict own authenticated handle suggest envelope exact type/identity, cap and no anonymous or aliased fallback',
    () async {
      final h = await fixture();
      final s = h.services.discovery;
      h.backend.on('GET', suggest, (r) {
        expect(r.url.queryParameters, {'q': 'invite', 'limit': '10'});
        return suggestions([person()], degraded: true);
      });
      expect((await s.suggestUsersExact(' invite ')).single.id, invitee);
      h.backend.on('GET', suggest, (_) => [person()]);
      await expectLater(s.suggestUsersExact('invite'), throwsFormatException);
      h.backend.on(
        'GET',
        suggest,
        (_) => suggestions([
          {...person(), 'type': 'PAGE'},
        ]),
      );
      await expectLater(s.suggestUsersExact('invite'), throwsFormatException);
      h.backend.on('GET', suggest, (_) => suggestions([person(), person()]));
      await expectLater(s.suggestUsersExact('invite'), throwsFormatException);
      h.backend.on(
        'GET',
        suggest,
        (_) => {
          ...suggestions([person()]),
          'nextCursor': 'not-allowed',
        },
      );
      await expectLater(s.suggestUsersExact('invite'), throwsFormatException);
    },
  );
  test(
    'actual inviteeIds native200 exact invited subset plus skipped complement, no fake eligibility',
    () async {
      final h = await fixture();
      final s = h.services.events;
      final event = await s.byIdExact(detail.id);
      h.backend.on('POST', invitePath, (r) {
        expect(jsonDecode(r.body), {
          'inviteeIds': [invitee],
        });
        return receipt();
      });
      final sent = await s.inviteOneExact(
        event,
        actor: 'u-me',
        inviteeId: invitee,
      );
      expect(sent.invited, 1);
      expect(sent.skipped, 0);
      h.backend.on('POST', invitePath, (_) => receipt(sent: false));
      final skipped = await s.inviteOneExact(
        event,
        actor: 'u-me',
        inviteeId: invitee,
      );
      expect(skipped.invited, 0);
      expect(skipped.skipped, 1);
      for (final invalid in [
        {
          'invited': [cohost.second],
          'skipped': 0,
        },
        {
          'invited': [invitee, invitee],
          'skipped': 0,
        },
        {'invited': [], 'skipped': 0},
        {
          'invited': [invitee],
          'skipped': 1,
        },
        http.Response(
          jsonEncode(receipt()),
          201,
          headers: {'content-type': 'application/json'},
        ),
      ]) {
        h.backend.on('POST', invitePath, (_) => invalid);
        await expectLater(
          s.inviteOneExact(event, actor: 'u-me', inviteeId: invitee),
          throwsA(anything),
        );
      }
      expect(h.backend.calls('POST', invitePath), hasLength(7));
      await expectLater(
        s.inviteOneExact(event, actor: 'not-manager', inviteeId: invitee),
        throwsFormatException,
      );
      expect(h.backend.calls('POST', invitePath), hasLength(7));
    },
  );

  testWidgets(
    'host current visible selected candidate explicit confirmation and exact receipt sends once',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend.on('POST', invitePath, (r) {
        expect(jsonDecode(r.body), {
          'inviteeIds': [invitee],
        });
        return receipt();
      });
      await open(t, h);
      await choose(t);
      expect(find.text(l.eventInviteConfirmTitle), findsOneWidget);
      expect(h.backend.calls('POST', invitePath), isEmpty);
      await t.tap(find.text(l.actionConfirm));
      await t.pumpAndSettle();
      expect(find.text(l.eventInviteSent), findsOneWidget);
      expect(h.backend.calls('POST', invitePath), hasLength(1));
      expect(find.text(l.eventInviteSkipped), findsNothing);
    },
  );

  testWidgets(
    'native skipped is truthful counts-only non-send, no inferred privacy or prior invite',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend.on('POST', invitePath, (_) => receipt(sent: false));
      await open(t, h);
      await choose(t);
      await t.tap(find.text(l.actionConfirm));
      await t.pumpAndSettle();
      expect(find.text(l.eventInviteSkipped), findsOneWidget);
      expect(find.text(l.eventInviteSent), findsNothing);
      expect(h.backend.calls('POST', invitePath), hasLength(1));
    },
  );
  testWidgets(
    'changed current event before dispatch is actual no send and new details',
    (t) async {
      final h = await fixture();
      final l = await english();
      await open(t, h);
      await choose(t);
      h.backend.on(
        'GET',
        detail.path,
        (_) => {...cohost.event(), 'title': 'Changed event title'},
      );
      await t.tap(find.text(l.actionConfirm));
      await t.pumpAndSettle();
      expect(h.backend.calls('POST', invitePath), isEmpty);
      expect(find.text(l.eventInviteContextChanged), findsOneWidget);
      expect(find.text('Changed event title'), findsWidgets);
    },
  );
  testWidgets(
    'ambiguous attempted request retires details and offers current review only, no second send',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend.on('POST', invitePath, (_) => http.Response('{}', 503));
      await open(t, h);
      await choose(t);
      await t.tap(find.text(l.actionConfirm));
      await t.pumpAndSettle();
      expect(find.text(l.eventInviteReviewTitle), findsOneWidget);
      expect(find.text(detail.join), findsNothing);
      expect(find.text(l.eventInviteSent), findsNothing);
      await t.tap(find.text(l.eventDetailReviewCurrent));
      await t.pumpAndSettle();
      expect(h.backend.calls('POST', invitePath), hasLength(1));
      expect(find.text(l.eventInviteSent), findsNothing);
    },
  );
  testWidgets(
    'old owner picker and confirmation retires selected identity and never dispatches',
    (t) async {
      final h = await fixture();
      final l = await english();
      await open(t, h);
      await choose(t);
      expect(find.textContaining('Visible invite candidate'), findsOneWidget);
      await detail.replace(h);
      await t.pumpAndSettle();
      expect(find.textContaining('Visible invite candidate'), findsNothing);
      expect(find.text(l.actionConfirm), findsNothing);
      expect(h.backend.calls('POST', invitePath), isEmpty);
    },
  );
  testWidgets(
    'late old owner suggestion cannot paint or dispatch in replacement picker',
    (t) async {
      final h = await fixture();
      final held = Completer<Object?>();
      h.backend.on('GET', suggest, (_) => held.future);
      await open(t, h);
      final button = find.byKey(const Key('event-invite'));
      await t.ensureVisible(button);
      await t.tap(button);
      await t.pumpAndSettle();
      final input = find.descendant(
        of: find.byType(BottomSheet),
        matching: find.byType(TextField),
      );
      await t.enterText(input, 'invite');
      await t.pump(const Duration(milliseconds: 350));
      await detail.replace(h);
      held.complete(suggestions([person()]));
      await t.pumpAndSettle();
      expect(find.text('Visible invite candidate'), findsNothing);
      expect(h.backend.calls('POST', invitePath), isEmpty);
    },
  );
  testWidgets(
    'late exact old owner invite receipt never reports success in replacement view',
    (t) async {
      final h = await fixture();
      final l = await english(), held = Completer<Object?>();
      h.backend.on('POST', invitePath, (_) => held.future);
      await open(t, h);
      await choose(t);
      await t.tap(find.text(l.actionConfirm));
      await t.pump();
      expect(find.text(detail.join), findsNothing);
      await detail.replace(h);
      held.complete(receipt());
      await t.pumpAndSettle();
      expect(find.text(l.eventInviteSent), findsNothing);
      expect(find.text(detail.join), findsNothing);
      expect(h.backend.calls('POST', invitePath), hasLength(1));
    },
  );
  testWidgets(
    'nonmanager has no invitation affordance or private suggestion read',
    (t) async {
      final h = await fixture(event: detail.event());
      await open(t, h);
      expect(find.byKey(const Key('event-invite')), findsNothing);
      expect(h.backend.calls('GET', suggest), isEmpty);
    },
  );
  testWidgets(
    'current authorized cohost may create invitation; exact receipt is counts-only',
    (t) async {
      final h = await cohost.fixture(
        actor: cohost.third,
        current: cohost.event(actor: cohost.second, cohosts: [cohost.third]),
      );
      final l = await english();
      h.backend.on('GET', '${detail.path}/discussion', (_) => cohost.page([]));
      h.backend.on('GET', suggest, (_) => suggestions([person()]));
      h.backend.on('POST', invitePath, (_) => receipt());
      await open(t, h);
      await choose(t);
      await t.tap(find.text(l.actionConfirm));
      await t.pumpAndSettle();
      expect(find.text(l.eventInviteSent), findsOneWidget);
      expect(h.backend.calls('POST', invitePath), hasLength(1));
    },
  );

  testWidgets(
    'exact created invitation remains confirmed even if independent current event refresh fails',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend.on('POST', invitePath, (_) {
        h.backend.on('GET', detail.path, (_) => http.Response('{}', 503));
        return receipt();
      });
      await open(t, h);
      await choose(t);
      await t.tap(find.text(l.actionConfirm));
      await t.pumpAndSettle();
      expect(find.text(l.eventInviteSent), findsOneWidget);
      expect(find.text(l.eventInviteReviewTitle), findsNothing);
      expect(find.text(detail.join), findsNothing);
      expect(h.backend.calls('POST', invitePath), hasLength(1));
    },
  );
}
