import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/notifications/notifications_screen.dart';
import 'support/harness.dart';

Map<String,Object?> row(String id, String actor) => {
  'id': id, 'category': 'MENTION', 'actorId': actor,
  'targetType': 'POST', 'targetId': 'post-$id',
  'createdAt': '2026-12-01T00:00:00Z', 'read': false,
};
Map<String,Object?> page(List<Object> items, String? next) => {
  'items': items, 'nextCursor': next, 'totalCount': null, 'empty': items.isEmpty,
};
void main() {
  testWidgets('empty cursor page continues, duplicate rows suppressed, null ends', (tester) async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    h.backend
      ..on('GET','/api/v1/notifications/page',(request) {
        switch (request.url.queryParameters['cursor']) {
          case null: return page([], 'first opaque/+');
          case 'first opaque/+': return page([row('one','Actor One')], 'next');
          case 'next': return page([row('one','Actor One'),row('two','Actor Two')], null);
          default: throw StateError('Unexpected cursor');
        }
      })
      ..on('GET','/api/v1/users/summaries',(request) => [
        for(final id in request.url.queryParametersAll['ids'] ?? const [])
          {'userId':id,'displayName':id,'verified':false},
      ]);
    await h.boot();
    await pumpScreen(tester,h,const NotificationsScreen());
    await tester.pumpAndSettle();
    final words = await english();
    final more = find.byKey(const Key('activity-load-more'));
    expect(more,findsOneWidget);
    await tester.tap(more);
    await tester.pumpAndSettle();
    expect(find.text(words.notificationMention('Actor One')),findsOneWidget);
    await tester.tap(more);
    await tester.pumpAndSettle();
    expect(find.text(words.notificationMention('Actor One')),findsOneWidget);
    expect(find.text(words.notificationMention('Actor Two')),findsOneWidget);
    expect(more,findsNothing);
    expect(h.backend.calls('GET','/api/v1/notifications/page'),hasLength(3));
    expect(h.backend.calls('GET','/api/v1/notifications'),isEmpty);
  });

  testWidgets('late continuation cannot populate a newly selected Activity tab', (tester) async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    final latePage = Completer<Map<String,Object?>>();
    h.backend
      ..on('GET','/api/v1/notifications/page',(request) {
        final query = request.url.queryParameters;
        if(query['tab']=='MENTIONS') return page([row('mention','Current actor')],null);
        if(query['cursor']!=null) return latePage.future;
        return page([row('initial','Initial actor')],'older');
      })
      ..on('GET','/api/v1/users/summaries',(request) => [
        for(final id in request.url.queryParametersAll['ids'] ?? const [])
          {'userId':id,'displayName':id,'verified':false},
      ]);
    await h.boot();
    await pumpScreen(tester,h,const NotificationsScreen());
    await tester.pumpAndSettle();
    final words = await english();
    await tester.tap(find.byKey(const Key('activity-load-more')));
    await tester.pump();
    await tester.tap(find.widgetWithText(ChoiceChip,words.notificationsTabMentions));
    await tester.pumpAndSettle();
    latePage.complete(page([row('retired','Old actor')],null));
    await tester.pumpAndSettle();
    expect(find.text(words.notificationMention('Current actor')),findsOneWidget);
    expect(find.text(words.notificationMention('Old actor')),findsNothing);
    expect(find.byKey(const Key('activity-load-more')),findsNothing);
  });
}
