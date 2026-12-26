import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/feed_screen.dart';
import 'support/harness.dart';

void main(){
 testWidgets('own reviewed post gets neutral review, never leaks to replacement', (t)async{
  final h=TestHarness();await h.boot();
  h.backend.on('POST','/api/v1/posts',(_)=>FakeBackend.json({},503));
  await h.services.outbox.enqueue(body:'private queued post',audience:'PRIVATE');
  await h.services.outbox.drain();
  await pumpScreen(t,h,const Scaffold(body:OutboxBanner()));
  await t.pumpAndSettle();
  final l=await english();
  expect(find.text(l.outboxPostReviewRequired),findsOneWidget);
  expect(h.services.outbox.pendingPostCount,0);
  await t.tap(find.text(l.composerReviewPosts));await t.pumpAndSettle();
  expect(find.text('private queued post'),findsOneWidget);
  await h.services.api.setTokens(const TokenPair(accessToken:'replacement-queue',refreshToken:'replacement-queue-r'));
  h.backend.on('GET','/api/v1/users/me',(_)=>{...viewerProfile,'userId':'other-owner'});
  await h.services.session.refreshProfile();
  await t.pumpAndSettle();
  expect(find.text('private queued post'),findsNothing);
  expect(h.services.outbox.reviewedPosts,isEmpty);
  expect(h.backend.calls('POST','/api/v1/posts'),hasLength(1));
 });
}
