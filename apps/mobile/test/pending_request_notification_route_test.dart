import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/profile/requests_screen.dart';
import 'package:nexora_mobile/src/services/push_service.dart';

import 'support/harness.dart';

const actor = '00000000-0000-4000-8000-000000000901';
const notification = '00000000-0000-4000-8000-000000000902';

void main() {
  test('backend request push resolves to own tray only', () {
    expect(pushTargetRoute('/requests'), '/requests');
    expect(pushTargetRoute('/requests?target=$actor'), '/requests');
    expect(pushTargetRoute('/requests/$actor'), '/activity');
  });
  for (final category in ['FRIEND_REQUEST', 'FOLLOW_REQUEST']) {
    testWidgets(
      '$category Activity user target opens recipient own requests, not profile',
      (tester) async {
        final h = TestHarness();
        h.backend
          ..on(
            'GET',
            '/api/v1/notifications/page',
            (_) => {
              'items': [
                {
                  'id': notification,
                  'category': category,
                  'actorId': actor,
                  'targetType': 'USER',
                  'targetId': actor,
                  'createdAt': '2026-12-01T00:00:00Z',
                  'read': false,
                },
              ],
              'nextCursor': null,
              'empty': false,
              'totalCount': null,
            },
          )
          ..on(
            'GET',
            '/api/v1/users/summaries',
            (_) => [
              {
                'userId': actor,
                'displayName': 'Synthetic requester',
                'handle': 'synthetic-requester',
              },
            ],
          )
          ..on(
            'GET',
            '/api/v1/graph/friend-requests/incoming/page',
            (_) => {
              'items': <Object>[],
              'nextCursor': null,
              'totalCount': null,
              'empty': true,
            },
          )
          ..on(
            'GET',
            '/api/v1/graph/friend-requests/outgoing/page',
            (_) => {
              'items': <Object>[],
              'nextCursor': null,
              'totalCount': null,
              'empty': true,
            },
          )
          ..on(
            'GET',
            '/api/v1/graph/follow-requests/page',
            (_) => {
              'items': <Object>[],
              'nextCursor': null,
              'totalCount': null,
              'empty': true,
            },
          );
        await bootApp(tester, h);
        final words = await english();
        GoRouter.of(tester.element(find.byType(HomeShell))).push('/activity');
        await tester.pumpAndSettle();
        final label = category == 'FRIEND_REQUEST'
            ? words.notificationFriendRequest('Synthetic requester')
            : words.notificationFollowRequest('Synthetic requester');
        await tester.tap(find.text(label));
        await tester.pumpAndSettle();
        expect(find.byType(RequestsScreen), findsOneWidget);
        expect(h.backend.calls('GET', '/api/v1/users/$actor'), isEmpty);
        expect(
          h.backend.calls('GET', '/api/v1/graph/friend-requests/incoming/page'),
          hasLength(1),
        );
        expect(
          h.backend.calls('GET', '/api/v1/graph/follow-requests/page'),
          hasLength(1),
        );
      },
    );
  }
}
