import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/models/post.dart';
import 'package:nexora_mobile/src/widgets/poll_view.dart';

import 'support/harness.dart';

/// A `PollView` as the API sends it. Counts are null until the viewer has voted or the poll has closed.
Map<String, Object?> pollJson({
  bool multipleChoice = false,
  bool closed = false,
  List<String> voted = const [],
  Map<String, int>? counts,
  int? voters,
}) {
  final visible = voted.isNotEmpty || closed;
  return {
    'id': 'poll1',
    'question': 'Tea or coffee?',
    'multipleChoice': multipleChoice,
    'closesAt': DateTime.now().toUtc().add(const Duration(days: 1)).toIso8601String(),
    'closed': closed,
    // Distinct voters, not selections — on a multiple-choice poll the option counts can sum to more.
    'totalVotes': voters ?? (visible ? (counts?.values.fold<int>(0, (a, b) => a + b) ?? 0) : 3),
    'options': [
      {'id': 'o1', 'label': 'Tea', 'voteCount': visible ? (counts?['o1'] ?? 0) : null},
      {'id': 'o2', 'label': 'Coffee', 'voteCount': visible ? (counts?['o2'] ?? 0) : null},
      {'id': 'o3', 'label': 'Neither', 'voteCount': visible ? (counts?['o3'] ?? 0) : null},
    ],
    'viewerOptionIds': voted,
    'resultsVisible': visible,
    'canVote': !closed,
  };
}

Future<TestHarness> ready() async {
  final harness = TestHarness();
  await harness.boot();
  return harness;
}

Future<void> pumpPoll(WidgetTester tester, TestHarness harness, Map<String, Object?> json) => pumpScreen(
      tester,
      harness,
      Scaffold(
        body: SingleChildScrollView(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: PollView(postId: 'p1', poll: Poll.fromJson(json)),
          ),
        ),
      ),
    );

void main() {
  testWidgets('a single-choice vote is one tap, and the results replace the ballot', (tester) async {
    final harness = await ready();
    harness.backend.on(
      'PUT',
      '/api/v1/posts/p1/polls/poll1/vote',
      (_) => pollJson(voted: ['o1'], counts: {'o1': 3, 'o2': 1, 'o3': 0}),
    );
    final l10n = await english();
    await pumpPoll(tester, harness, pollJson());

    // Before voting there are no percentages: the server withholds the counts.
    expect(find.textContaining('%'), findsNothing);
    await tester.tap(find.byKey(const Key('poll-option-o1')));
    await tester.pumpAndSettle();

    final call = harness.backend.calls('PUT', '/api/v1/posts/p1/polls/poll1/vote').single;
    expect(jsonDecode(call.body), {'optionIds': ['o1']});
    expect(find.text('75%'), findsOneWidget);
    expect(find.text('25%'), findsOneWidget);
    expect(find.text(l10n.pollChangeVote), findsOneWidget);
    expect(find.text(l10n.pollWithdrawVote), findsOneWidget);
  });

  testWidgets('a vote can be withdrawn while the poll is open', (tester) async {
    final harness = await ready();
    harness.backend.on('DELETE', '/api/v1/posts/p1/polls/poll1/vote', (_) => pollJson());
    final l10n = await english();
    await pumpPoll(tester, harness, pollJson(voted: ['o2'], counts: {'o1': 1, 'o2': 1}));

    await tester.tap(find.byKey(const Key('poll-withdraw')));
    await tester.pumpAndSettle();

    expect(harness.backend.calls('DELETE', '/api/v1/posts/p1/polls/poll1/vote'), hasLength(1));
    expect(find.text(l10n.pollVoteWithdrawn), findsOneWidget);
    // Back to a ballot.
    expect(find.byKey(const Key('poll-option-o1')), findsOneWidget);
    expect(find.text(l10n.pollWithdrawVote), findsNothing);
  });

  testWidgets('changing a vote replaces the whole ballot', (tester) async {
    final harness = await ready();
    harness.backend.on(
      'PUT',
      '/api/v1/posts/p1/polls/poll1/vote',
      (_) => pollJson(voted: ['o3'], counts: {'o1': 1, 'o3': 1}),
    );
    await pumpPoll(tester, harness, pollJson(voted: ['o1'], counts: {'o1': 2}));

    await tester.tap(find.byKey(const Key('poll-change')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('poll-option-o3')));
    await tester.pumpAndSettle();

    expect(jsonDecode(harness.backend.calls('PUT', '/api/v1/posts/p1/polls/poll1/vote').single.body),
        {'optionIds': ['o3']});
    expect(find.text('50%'), findsNWidgets(2));
  });

  testWidgets('multiple choice collects several options before one Vote', (tester) async {
    final harness = await ready();
    harness.backend.on(
      'PUT',
      '/api/v1/posts/p1/polls/poll1/vote',
      (_) => pollJson(multipleChoice: true, voted: ['o1', 'o3'], counts: {'o1': 1, 'o3': 1}, voters: 1),
    );
    final l10n = await english();
    await pumpPoll(tester, harness, pollJson(multipleChoice: true));

    expect(find.text(l10n.pollChooseMany), findsOneWidget);
    final vote = find.byKey(const Key('poll-submit'));
    expect(tester.widget<FilledButton>(vote).onPressed, isNull, reason: 'nothing chosen yet');

    await tester.tap(find.byKey(const Key('poll-option-o1')));
    await tester.tap(find.byKey(const Key('poll-option-o3')));
    await tester.pump();
    expect(harness.backend.calls('PUT', '/api/v1/posts/p1/polls/poll1/vote'), isEmpty, reason: 'not yet sent');
    await tester.tap(vote);
    await tester.pumpAndSettle();

    final body = jsonDecode(harness.backend.calls('PUT', '/api/v1/posts/p1/polls/poll1/vote').single.body);
    expect((body['optionIds'] as List).toSet(), {'o1', 'o3'});
    expect(find.text('100%'), findsNWidgets(2));
  });

  testWidgets('410 POLL_CLOSED shows the final result instead of a stale ballot', (tester) async {
    final harness = await ready();
    harness.backend
      ..on(
        'PUT',
        '/api/v1/posts/p1/polls/poll1/vote',
        (_) => FakeBackend.json({
          'error': {'code': 'POLL_CLOSED', 'message': 'This poll has closed.'},
        }, 410),
      )
      ..on('GET', '/api/v1/posts/p1', (_) => {
            'id': 'p1',
            'authorId': 'u-priya',
            'body': 'Settle this',
            'createdAt': DateTime.now().toUtc().toIso8601String(),
            'kind': 'POLL',
            'poll': pollJson(closed: true, counts: {'o1': 4, 'o2': 4}),
          });
    final l10n = await english();
    await pumpPoll(tester, harness, pollJson());

    await tester.tap(find.byKey(const Key('poll-option-o2')));
    await tester.pumpAndSettle();

    expect(harness.backend.calls('GET', '/api/v1/posts/p1'), hasLength(1), reason: 're-read for final counts');
    expect(find.text(l10n.pollClosedNow), findsOneWidget);
    expect(find.textContaining(l10n.pollFinalResult), findsOneWidget);
    expect(find.text('50%'), findsNWidgets(2));
    expect(find.byKey(const Key('poll-option-o1')), findsNothing, reason: 'no ballot on a closed poll');
    expect(find.text(l10n.pollChangeVote), findsNothing);
  });

  testWidgets('a closed poll never offers a ballot', (tester) async {
    final harness = await ready();
    final l10n = await english();
    await pumpPoll(tester, harness, pollJson(closed: true, counts: {'o1': 1}));

    expect(find.byKey(const Key('poll-option-o1')), findsNothing);
    expect(find.textContaining(l10n.pollFinalResult), findsOneWidget);
    expect(find.text('100%'), findsOneWidget);
  });
}
