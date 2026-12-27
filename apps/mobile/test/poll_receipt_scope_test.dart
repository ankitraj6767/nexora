import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/models/post.dart';
import 'package:nexora_mobile/src/widgets/poll_view.dart';

import 'comment_owner_review_test.dart' show replace;
import 'poll_test.dart'
    show
        postId,
        pollId,
        o1,
        o2,
        o3,
        postPath,
        votePath,
        pollJson,
        ready,
        pumpPoll;
import 'support/harness.dart';

const otherPoll = '33333333-3333-4333-8333-333333333333';
const otherPost = '44444444-4444-4444-8444-444444444444';
const refreshKey = Key('poll-review-refresh');
const first = Key('poll-option-$o1');
const second = Key('poll-option-$o2');

Map<String, Object?> postRow(Object poll, {String id = postId}) => {
  'id': id,
  'poll': poll,
};
Poll parsed(Map<String, Object?> row) =>
    Poll.fromJson(Map<String, dynamic>.from(row));
Map<String, Object?> voted({String option = o1}) => pollJson(
  voted: [option],
  counts: {
    o1: option == o1 ? 3 : 1,
    o2: option == o2 ? 3 : 1,
    o3: option == o3 ? 3 : 0,
  },
);
Future<void> tap(WidgetTester t, Key key) async {
  await t.tap(find.byKey(key));
  await t.pumpAndSettle();
}

void main() {
  test(
    'exact current projection preserves distinct headcount and never retains malformed hidden counts',
    () {
      final hidden = parsed(pollJson());
      expect(hidden.confirmed, true);
      expect(hidden.totalVotes, 3);
      expect(hidden.options.every((o) => o.voteCount == null), true);
      final multi = parsed(
        pollJson(
          multipleChoice: true,
          voted: [o1, o3],
          counts: {o1: 1, o3: 1},
          voters: 1,
        ),
      );
      expect(multi.confirmed, true);
      expect(multi.totalVotes, 1);
      for (final bad in [
        {...pollJson(), 'totalVotes': null},
        {...pollJson(), 'totalVotes': -1},
        {
          ...pollJson(),
          'options': [
            {'id': o1, 'label': 'Tea', 'voteCount': 8},
            {'id': o2, 'label': 'Coffee'},
          ],
        },
        {
          ...pollJson(),
          'options': [
            {'id': o1, 'label': 'Tea'},
            {'id': o1, 'label': 'Duplicate'},
          ],
        },
        {
          ...pollJson(),
          'viewerOptionIds': [o1],
        },
        {
          ...voted(),
          'viewerOptionIds': [otherPoll],
        },
        {
          ...voted(),
          'viewerOptionIds': [o1, o1],
        },
        {
          ...voted(),
          'viewerOptionIds': [o1, o2],
        },
        {...voted(), 'totalVotes': 1},
        {...voted(), 'totalVotes': 99},
        {...pollJson(), 'canVote': false},
        {...pollJson(), 'closesAt': 'invalid'},
      ]) {
        final unconfirmed = parsed(bad);
        expect(unconfirmed.confirmed, false);
        expect(unconfirmed.options, isEmpty);
        expect(unconfirmed.viewerOptionIds, isEmpty);
      }
    },
  );
  test(
    'exact vote current definition and desired set, non200 or malformed receipt never confirms',
    () async {
      final h = await ready();
      final prior = parsed(pollJson());
      for (final bad in [
        {...voted(), 'id': otherPoll},
        {...voted(), 'question': 'Other question'},
        {...voted(), 'multipleChoice': true},
        {...voted(), 'closesAt': '2020-01-01T00:00:00Z'},
        voted(option: o2),
        {...voted(), 'totalVotes': 1},
        FakeBackend.json(voted(), 201),
        http.Response('', 204),
      ]) {
        h.backend.on('PUT', votePath, (_) => bad);
        await expectLater(
          h.services.posts.voteExact(postId, prior, [
            o1,
          ], scopeCurrent: () => true),
          throwsA(isA<ApiException>()),
        );
      }
      h.backend.on('PUT', votePath, (_) => voted());
      final result = await h.services.posts.voteExact(postId, prior, [
        o1,
      ], scopeCurrent: () => true);
      expect(result.viewerOptionIds, {o1});
      expect(h.backend.calls('PUT', votePath), hasLength(9));
      expect(
        h.backend.calls('GET', postPath),
        isEmpty,
        reason: 'deliberate exact desired set uses server lock/gate',
      );
      for (final ids in [
        <String>[],
        [o1, o1],
        [otherPoll],
        [o1, o2],
      ]) {
        await expectLater(
          h.services.posts.voteExact(
            postId,
            prior,
            ids,
            scopeCurrent: () => true,
          ),
          throwsA(isA<ApiException>()),
        );
      }
      expect(h.backend.calls('PUT', votePath), hasLength(9));
    },
  );
  test(
    'fresh own post review exact current target and immutable poll, never stale or partial',
    () async {
      final h = await ready();
      final prior = parsed(pollJson());
      for (final bad in [
        postRow(voted(), id: otherPost),
        postRow({...voted(), 'id': otherPoll}),
        postRow({...voted(), 'question': 'Different'}),
        http.Response(
          jsonEncode(postRow(voted())),
          200,
          headers: {'content-type': 'application/json', 'age': '10'},
        ),
        http.Response(
          jsonEncode(postRow(voted())),
          206,
          headers: {'content-type': 'application/json'},
        ),
      ]) {
        h.backend.on('GET', postPath, (_) => bad);
        await expectLater(
          h.services.posts.readPollExact(
            postId,
            pollId,
            prior: prior,
            scopeCurrent: () => true,
          ),
          throwsA(isA<ApiException>()),
        );
      }
      h.backend.on('GET', postPath, (_) => postRow(voted(option: o2)));
      expect(
        (await h.services.posts.readPollExact(
          postId,
          pollId,
          prior: prior,
          scopeCurrent: () => true,
        )).viewerOptionIds,
        {o2},
      );
      expect(
        h.backend.calls('GET', postPath).last.headers['cache-control'],
        contains('no-cache'),
      );
      expect(h.backend.calls('PUT', votePath), isEmpty);
    },
  );
  testWidgets(
    'wrong desired ballot HTTP200 is unconfirmed; explicit current read only, no replay or false callback',
    (t) async {
      final h = await ready();
      final receipts = <Poll>[];
      h.backend.on('PUT', votePath, (_) => voted(option: o2));
      await pumpPoll(t, h, pollJson(), onChanged: receipts.add);
      await tap(t, first);
      expect(receipts, isEmpty);
      expect(find.byKey(refreshKey), findsOneWidget);
      expect(find.textContaining('%'), findsNothing);
      expect(h.backend.calls('GET', postPath), isEmpty);
      h.backend.on('GET', postPath, (_) => postRow(voted(option: o2)));
      await tap(t, refreshKey);
      expect(receipts.single.viewerOptionIds, {o2});
      expect(h.backend.calls('PUT', votePath), hasLength(1));
      expect(h.backend.calls('GET', postPath), hasLength(1));
      expect(find.byKey(refreshKey), findsNothing);
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets(
    'attempted503 hides prior ballot and counts; refresh exact current own poll without retry',
    (t) async {
      final h = await ready();
      final receipts = <Poll>[];
      h.backend.on(
        'PUT',
        votePath,
        (_) => http.Response(
          '{}',
          503,
          headers: {'content-type': 'application/json'},
        ),
      );
      await pumpPoll(t, h, pollJson(), onChanged: receipts.add);
      await tap(t, first);
      expect(receipts, isEmpty);
      expect(find.byKey(refreshKey), findsOneWidget);
      expect(h.backend.calls('GET', postPath), isEmpty);
      h.backend.on('GET', postPath, (_) => postRow(pollJson()));
      await tap(t, refreshKey);
      expect(receipts.single.viewerOptionIds, isEmpty);
      expect(find.byKey(first), findsOneWidget);
      expect(h.backend.calls('PUT', votePath), hasLength(1));
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets(
    'withdraw response showing previous ballot never claims withdrawal; exact hidden current read restores choice',
    (t) async {
      final h = await ready();
      final receipts = <Poll>[];
      h.backend.on('DELETE', votePath, (_) => voted());
      await pumpPoll(t, h, voted(), onChanged: receipts.add);
      await tap(t, const Key('poll-withdraw'));
      expect(receipts, isEmpty);
      expect(find.byKey(refreshKey), findsOneWidget);
      expect(find.text((await english()).pollVoteWithdrawn), findsNothing);
      h.backend.on('GET', postPath, (_) => postRow(pollJson()));
      await tap(t, refreshKey);
      expect(receipts.single.viewerOptionIds, isEmpty);
      expect(receipts.single.options.every((o) => o.voteCount == null), true);
      expect(find.textContaining('%'), findsNothing);
      expect(h.backend.calls('DELETE', votePath), hasLength(1));
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets(
    '410 then wrong poll read does not invent final result; explicit exact closed read confirms final counts',
    (t) async {
      final h = await ready();
      final receipts = <Poll>[];
      h.backend.on(
        'PUT',
        votePath,
        (_) => FakeBackend.json({
          'error': {'code': 'POLL_CLOSED', 'message': 'Closed'},
        }, 410),
      );
      final closed = pollJson(closed: true, counts: {o1: 2, o2: 2});
      h.backend.on(
        'GET',
        postPath,
        (_) => postRow({...closed, 'id': otherPoll}),
      );
      await pumpPoll(t, h, pollJson(), onChanged: receipts.add);
      await tap(t, first);
      final l = await english();
      expect(receipts, isEmpty);
      expect(find.byKey(refreshKey), findsOneWidget);
      expect(find.textContaining(l.pollFinalResult), findsNothing);
      expect(find.textContaining('%'), findsNothing);
      h.backend.on('GET', postPath, (_) => postRow(closed));
      await tap(t, refreshKey);
      expect(receipts.single.closed, true);
      expect(find.text('50%'), findsNWidgets(2));
      expect(h.backend.calls('PUT', votePath), hasLength(1));
      expect(h.backend.calls('GET', postPath), hasLength(2));
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets(
    'local deadline retires ballot but does not synthesize final counts or automatic read',
    (t) async {
      final h = await ready();
      final receipts = <Poll>[];
      final ends = DateTime.now()
          .toUtc()
          .add(const Duration(seconds: 30))
          .toIso8601String();
      final open = {...pollJson(), 'closesAt': ends};
      await pumpPoll(t, h, open, onChanged: receipts.add);
      await t.pumpAndSettle();
      expect(find.byKey(first), findsOneWidget);
      await t.pump(const Duration(seconds: 35));
      await t.pumpAndSettle();
      expect(find.byKey(first), findsNothing);
      expect(find.byKey(refreshKey), findsOneWidget);
      expect(
        find.textContaining((await english()).pollFinalResult),
        findsNothing,
      );
      expect(h.backend.calls('GET', postPath), isEmpty);
      expect(receipts, isEmpty);
      h.backend.on(
        'GET',
        postPath,
        (_) => postRow({
          ...pollJson(closed: true, counts: {o1: 2, o2: 2}),
          'closesAt': ends,
        }),
      );
      await tap(t, refreshKey);
      expect(receipts.single.closed, true);
      expect(find.text('50%'), findsNWidgets(2));
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets(
    'old owner late vote response never displays counts or emits replacement callback',
    (t) async {
      final h = await ready();
      final receipts = <Poll>[], barrier = Completer<Object?>();
      h.backend.on('PUT', votePath, (_) => barrier.future);
      await pumpPoll(t, h, pollJson(), onChanged: receipts.add);
      await t.tap(find.byKey(first));
      await t.pump();
      expect(h.backend.calls('PUT', votePath), hasLength(1));
      await replace(h);
      await t.pumpAndSettle();
      barrier.complete(voted());
      await t.pumpAndSettle();
      expect(receipts, isEmpty);
      expect(find.textContaining('%'), findsNothing);
      expect(find.byKey(first), findsNothing);
      expect(h.backend.calls('GET', postPath), isEmpty);
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets(
    'reused target while old vote in-flight cannot adopt old result or callback',
    (t) async {
      final h = await ready();
      final receipts = <Poll>[], barrier = Completer<Object?>();
      h.backend.on('PUT', votePath, (_) => barrier.future);
      var target = postId;
      var poll = parsed(pollJson());
      late StateSetter refresh;
      await pumpScreen(
        t,
        h,
        Scaffold(
          body: StatefulBuilder(
            builder: (context, update) {
              refresh = update;
              return PollView(
                postId: target,
                poll: poll,
                onChanged: receipts.add,
              );
            },
          ),
        ),
      );
      await t.pumpAndSettle();
      await t.tap(find.byKey(first));
      await t.pump();
      expect(h.backend.calls('PUT', votePath), hasLength(1));
      refresh(() {
        target = otherPost;
        poll = parsed({
          ...pollJson(),
          'id': otherPoll,
          'question': 'Other current poll',
        });
      });
      await t.pumpAndSettle();
      barrier.complete(voted());
      await t.pumpAndSettle();
      expect(receipts, isEmpty);
      expect(find.text('Other current poll'), findsOneWidget);
      expect(find.textContaining('%'), findsNothing);
      expect(find.byKey(first), findsOneWidget);
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets(
    'invalid initial hidden counts never rendered; explicit exact current read enables ballot',
    (t) async {
      final h = await ready();
      final broken = {
        ...pollJson(),
        'options': [
          {'id': o1, 'label': 'Sensitive invalid count', 'voteCount': 99},
          {'id': o2, 'label': 'Other'},
        ],
      };
      await pumpPoll(t, h, broken);
      await t.pumpAndSettle();
      expect(find.text('Sensitive invalid count'), findsNothing);
      expect(find.textContaining('%'), findsNothing);
      expect(find.byKey(refreshKey), findsOneWidget);
      h.backend.on('GET', postPath, (_) => postRow(pollJson()));
      await tap(t, refreshKey);
      expect(find.byKey(first), findsOneWidget);
      expect(find.textContaining('%'), findsNothing);
      expect(h.backend.calls('PUT', votePath), isEmpty);
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets(
    'same target list refresh while attempted mutation remains explicit review, no late adoption',
    (t) async {
      final h = await ready();
      final receipts = <Poll>[], barrier = Completer<Object?>();
      h.backend.on('PUT', votePath, (_) => barrier.future);
      var poll = parsed(pollJson());
      late StateSetter refresh;
      await pumpScreen(
        t,
        h,
        Scaffold(
          body: StatefulBuilder(
            builder: (context, update) {
              refresh = update;
              return PollView(
                postId: postId,
                poll: poll,
                onChanged: receipts.add,
              );
            },
          ),
        ),
      );
      await t.pumpAndSettle();
      await t.tap(find.byKey(first));
      await t.pump();
      expect(h.backend.calls('PUT', votePath), hasLength(1));
      refresh(() => poll = parsed(voted(option: o2)));
      await t.pumpAndSettle();
      expect(find.byKey(refreshKey), findsOneWidget);
      barrier.complete(voted());
      await t.pumpAndSettle();
      expect(receipts, isEmpty);
      expect(find.byKey(refreshKey), findsOneWidget);
      expect(find.textContaining('%'), findsNothing);
      h.backend.on('GET', postPath, (_) => postRow(voted(option: o2)));
      await tap(t, refreshKey);
      expect(receipts.single.viewerOptionIds, {o2});
      expect(h.backend.calls('PUT', votePath), hasLength(1));
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets(
    'same owner cached validation loss during vote retires busy and late receipt; explicit reread after validation',
    (t) async {
      final h = await ready();
      final receipts = <Poll>[], barrier = Completer<Object?>();
      h.backend.on('PUT', votePath, (_) => barrier.future);
      await pumpPoll(t, h, pollJson(), onChanged: receipts.add);
      await t.tap(find.byKey(first));
      await t.pump();
      expect(h.backend.calls('PUT', votePath), hasLength(1));
      final epoch = h.services.api.credentialEpoch;
      h.backend.offline = true;
      await h.services.session.retryValidation();
      await t.pumpAndSettle();
      expect(h.services.session.profileCacheOwner, 'u-me');
      expect(h.services.session.isValidated, false);
      expect(h.services.api.credentialEpoch, epoch);
      barrier.complete(voted());
      await t.pumpAndSettle();
      expect(receipts, isEmpty);
      expect(find.byKey(refreshKey), findsOneWidget);
      expect(t.widget<TextButton>(find.byKey(refreshKey)).onPressed, isNull);
      h.backend.offline = false;
      await h.services.session.retryValidation();
      await t.pumpAndSettle();
      expect(h.services.session.isValidated, true);
      h.backend.on('GET', postPath, (_) => postRow(voted()));
      await tap(t, refreshKey);
      expect(receipts.single.viewerOptionIds, {o1});
      expect(h.backend.calls('PUT', votePath), hasLength(1));
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
}
