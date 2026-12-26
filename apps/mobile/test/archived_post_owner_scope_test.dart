import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/archived_posts_screen.dart';
import 'support/harness.dart';

const list = '/api/v1/posts/archived';
const post = '/api/v1/posts/archived-post';
const archive = '$post/archive';
Map<String, Object?> row({bool archived = true,String owner='u-me'}) => {
  'id':'archived-post','authorId':owner,'isOwn':true,'state':'PUBLISHED',
  'pendingApproval':false,'body':'private archived caption','audience':'PUBLIC',
  'createdAt':DateTime.now().subtract(const Duration(minutes:2)).toUtc().toIso8601String(),
  'archivedAt':archived?DateTime.now().subtract(const Duration(minutes:1)).toUtc().toIso8601String():null,
};
Future<TestHarness> open(WidgetTester t, {Map<String,Object?>? fixture}) async {
  t.view.physicalSize=const Size(800,1100);
  t.view.devicePixelRatio=1;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
  final h=TestHarness();
  h.backend.on('GET',list,(_)=>{'items':[fixture ?? row()],'nextCursor':null});
  await h.boot();await pumpScreen(t,h,const ArchivedPostsScreen());await t.pumpAndSettle();
  return h;
}
Future<void> replace(TestHarness h) async {
  await h.services.api.setTokens(const TokenPair(accessToken:'new-archive-access',refreshToken:'new-archive-refresh'));
}
Future<void> menu(WidgetTester t) async {
  final l=await english();
  await t.tap(find.byTooltip(l.postMoreOptions));
  await t.pumpAndSettle();
}
void main(){
  testWidgets('owner replacement retires already visible private archive and overflow',(t)async{
    final h=await open(t); final l=await english();
    expect(find.text('private archived caption'),findsOneWidget);
    await menu(t);
    expect(find.byKey(const Key('post-menu-archive')),findsOneWidget);
    await replace(h);await t.pumpAndSettle();
    expect(find.text('private archived caption'),findsNothing);
    expect(find.byKey(const Key('post-menu-archive')),findsNothing);
    expect(find.text(l.deleteAccountScreenSessionChanged),findsWidgets);
    expect(h.backend.calls('DELETE',archive),isEmpty);
    expect(h.backend.calls('DELETE',post),isEmpty);
  });
  testWidgets('nested edit and place drafts retire without cross-owner PATCH',(t)async{
    final h=await open(t);final l=await english();
    await menu(t);await t.tap(find.text(l.postMenuEdit));await t.pumpAndSettle();
    await t.enterText(find.byKey(const Key('edit-post-body')),'private replacement draft');
    await t.tap(find.byKey(const Key('edit-place')));await t.pumpAndSettle();
    await t.enterText(find.byKey(const Key('place-name')),'private place');
    await replace(h);await t.pumpAndSettle();
    expect(find.text('private place'),findsNothing);
    expect(find.byKey(const Key('place-name')),findsNothing);
    expect(find.byKey(const Key('edit-post-body')),findsNothing);
    expect(find.text('private replacement draft'),findsNothing);
    expect(h.backend.calls('PATCH',post),isEmpty);
  });
  testWidgets('wrong restore receipt keeps row and disables repeat until fresh own read',(t)async{
    final h=await open(t);final l=await english();
    h.backend.on('DELETE',archive,(_)=>row(archived:false,owner:'other'));
    await menu(t);
    await t.ensureVisible(find.byKey(const Key('post-menu-archive')));await t.pumpAndSettle();await t.tap(find.byKey(const Key('post-menu-archive')));await t.pumpAndSettle();
    expect(find.text('private archived caption'),findsOneWidget);
    expect(find.text(l.postUnarchivedDone),findsNothing);
    expect(h.backend.calls('DELETE',archive),hasLength(1));
    expect(h.backend.calls('DELETE',archive).single.followRedirects,isFalse);
    await menu(t);
    expect(t.widget<ListTile>(find.byKey(const Key('post-menu-archive'))).enabled,isFalse);
  });
  testWidgets('late exact restore receipt cannot repaint replacement',(t)async{
    final h=await open(t);final l=await english();
    final held=Completer<Object?>();
    h.backend.on('DELETE',archive,(_)=>held.future);
    await menu(t);await t.ensureVisible(find.byKey(const Key('post-menu-archive')));await t.pumpAndSettle();await t.tap(find.byKey(const Key('post-menu-archive')));await t.pump();
    expect(h.backend.calls('DELETE',archive),hasLength(1));
    await replace(h);await t.pumpAndSettle();
    held.complete(row(archived:false));await t.pumpAndSettle();
    expect(find.text(l.postUnarchivedDone),findsNothing);
    expect(find.text('private archived caption'),findsNothing);
  });
  test('own archive/restore exact 200, delete exact empty 204',()async{
    final h=TestHarness();await h.boot();addTearDown(h.services.dispose);
    h.backend.on('PUT',archive,(_)=>FakeBackend.json(row(),201));
    await expectLater(h.services.posts.archive('archived-post',expectedAuthor:'u-me'),throwsA(anything));
    h.backend.on('PUT',archive,(_)=>row());
    expect((await h.services.posts.archive('archived-post',expectedAuthor:'u-me')).isArchived,isTrue);
    h.backend.on('DELETE',archive,(_)=>row(archived:false));
    expect((await h.services.posts.unarchive('archived-post',expectedAuthor:'u-me')).isArchived,isFalse);
    h.backend.on('DELETE',post,(_)=>http.Response('not empty',204));
    await expectLater(h.services.posts.delete('archived-post'),throwsA(anything));
    h.backend.on('DELETE',post,(_)=>http.Response('',204));
    await h.services.posts.delete('archived-post');
    expect(h.backend.calls('DELETE',post).every((r)=>!r.followRedirects),isTrue);
  });
  testWidgets('own page archive uses opaque page identity, never requires hidden operator UUID',(t)async{
    const page={'pageId':'page-own','slug':'page-own','name':'Own page','verified':false};
    final pagePost={...row(),'authorId':null,'authorPage':page};
    final h=await open(t,fixture:pagePost);
    final l=await english();
    expect(find.text('private archived caption'),findsOneWidget);
    h.backend.on('DELETE',archive,(_)=>{...pagePost,'archivedAt':null});
    await menu(t);
    await t.ensureVisible(find.byKey(const Key('post-menu-archive')));await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('post-menu-archive')));await t.pumpAndSettle();
    expect(h.backend.calls('DELETE',archive),hasLength(1));
    expect(find.text(l.postUnarchivedDone),findsOneWidget);
    expect(find.text('private archived caption'),findsNothing);
  });
}
