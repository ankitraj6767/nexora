import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/home/scheduled_posts_screen.dart';

import 'support/harness.dart';

const _id = '11111111-1111-4111-8111-111111111111';
const _post = '/api/v1/posts/$_id';
const _text = 'Synthetic scheduled note';

void main() {
  for (final status in [200, 204, 404, 405]) {
    testWidgets(
      'scheduled cancel uses only the scheduled endpoint after $status',
      (tester) async {
        final harness = TestHarness();
        harness.backend
          ..on(
            'GET',
            '/api/v1/posts/scheduled',
            (_) => {
              'items': [
                {
                  'id': _id,
                  'authorId': 'u-me',
                  'body': _text,
                  'audience': 'PUBLIC',
                  'createdAt': '2026-10-01T01:00:00Z',
                  'scheduledFor': '2026-10-01T02:00:00Z',
                  'state': 'SCHEDULED',
                  'isOwn': true,
                },
              ],
              'nextCursor': null,
            },
          )
          ..on(
            'DELETE',
            '$_post/schedule',
            (_) => status == 204 ? http.Response('',204) : FakeBackend.json(
              status < 300
                  ? null
                  : {
                      'error': {
                        'code': 'POST_NOT_FOUND',
                        'message': 'Inert failure',
                      },
                    },
              status,
            ),
          );
        await harness.boot();
        final l10n = await english();
        await pumpScreen(tester, harness, const ScheduledPostsScreen());
        await tester.pumpAndSettle();

        await tester.tap(find.text(l10n.actionDelete));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
        expect(harness.backend.calls('DELETE', '$_post/schedule'), isEmpty);
        await tester.tap(
          find.descendant(
            of: find.byType(AlertDialog),
            matching: find.text(l10n.actionDelete),
          ),
        );
        await tester.pumpAndSettle();

        expect(
          harness.backend.calls('DELETE', '$_post/schedule'),
          hasLength(1),
        );
        expect(harness.backend.calls('DELETE', _post), isEmpty);
        expect(find.text(_text), status == 204 ? findsNothing : findsOneWidget);
        if (status == 404) {
          expect(find.text(l10n.postUnavailableTitle), findsOneWidget);
        }
      },
    );
  }
}
