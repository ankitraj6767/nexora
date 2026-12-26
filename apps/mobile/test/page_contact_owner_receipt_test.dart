import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/pages/page_contact_editor.dart';
import 'package:nexora_mobile/src/models/page_profile.dart';
import 'page_detail_owner_receipt_test.dart' show id, otherId, path, page, fixture, replace, contact;
import 'support/harness.dart';

const newPhone='+91 12345 67890';
const changedPhone='+91 12345 67891';
const oldDraftPhone='+91 12345 67892';
final phoneField=find.byKey(const Key('page-edit-phone'));
final save=find.byKey(const Key('page-edit-save'));

Widget launchEditor(Map<String,Object?> initial)=>Builder(builder:(context)=>Scaffold(body:TextButton(
  onPressed:()=>showPageContactEditor(context,PageProfile.fromJson(initial)),child:const Text('Open editor'))));
Future<void> open(WidgetTester t,TestHarness h,{Map<String,Object?>? initial}) async {
  await pumpScreen(t,h,launchEditor(initial??page(phone:oldDraftPhone)));
  await t.tap(find.text('Open editor'));await t.pumpAndSettle();
}

void main() {
  test('sparse exact PATCH200 selected current admin, clearing null, no mismatched value success',()async {
    final h=await fixture();final baseline=await h.services.pages.byIdExact(id);
    h.backend.on('PATCH',path,(r){
      expect(jsonDecode(r.body),{'contactPhone':newPhone,'ctaType':'','contactAddress':''});
      return {...page(phone:newPhone,cta:null),'contactAddress':null};
    });
    final saved=await h.services.pages.updateContacts(baseline,{'contactPhone':newPhone,'ctaType':'','contactAddress':''});
    expect(saved.contactPhone,newPhone);expect(saved.ctaType,isNull);expect(saved.ctaUrl,isNull);
    for(final raw in [page(phone:contact),page(target:otherId,phone:newPhone),page(role:'EDITOR',phone:newPhone),
      {...page(phone:newPhone),'ownerUserId':'different-owner'}]) {
      h.backend.on('PATCH',path,(_)=>raw);
      await expectLater(h.services.pages.updateContacts(baseline,{'contactPhone':newPhone}),throwsA(isA<FormatException>()));
    }
    h.backend.on('PATCH',path,(_)=>FakeBackend.json(page(phone:newPhone),201));
    await expectLater(h.services.pages.updateContacts(baseline,{'contactPhone':newPhone}),throwsA(anything));
  });

  testWidgets('editor loads current admin contact, not passed stale data; exact sparse save',(t)async {
    final h=await fixture();final l=await english();
    h.backend.on('PATCH',path,(r){
      expect(jsonDecode(r.body),{'contactPhone':newPhone});return page(phone:newPhone);
    });
    await open(t,h);
    expect(t.widget<TextFormField>(phoneField).controller!.text,contact);
    expect(find.text(oldDraftPhone),findsNothing);
    await t.enterText(phoneField,newPhone);await t.tap(save);await t.pumpAndSettle();
    expect(h.backend.calls('GET',path),hasLength(2));expect(h.backend.calls('PATCH',path),hasLength(1));
    expect(find.text('Open editor'),findsOneWidget);expect(find.text(l.pageEditSaved),findsOneWidget);
  });

  testWidgets('direct editor with current non-admin role cannot show stale private fields',(t)async {
    final h=await fixture(current:page(role:'EDITOR',phone:changedPhone));
    await open(t,h);expect(phoneField,findsNothing);expect(save,findsNothing);
    expect(find.text(oldDraftPhone),findsNothing);expect(find.text(changedPhone),findsNothing);
    expect(h.backend.calls('PATCH',path),isEmpty);
  });

  testWidgets('fresh baseline changed before save: retain draft read-only, no write, explicit current review',(t)async {
    final h=await fixture();final l=await english();await open(t,h);
    await t.enterText(phoneField,newPhone);
    h.backend.on('GET',path,(_)=>page(phone:changedPhone));
    await t.tap(save);await t.pumpAndSettle();
    expect(find.text(l.pageEditReviewUnconfirmed),findsOneWidget);
    expect(t.widget<TextFormField>(phoneField).controller!.text,newPhone);
    expect(t.widget<FilledButton>(save).onPressed,isNull);expect(h.backend.calls('PATCH',path),isEmpty);
    await t.tap(find.text(l.pageEditReviewRefresh));await t.pumpAndSettle();
    expect(find.text('Open editor'),findsOneWidget);expect(h.backend.calls('PATCH',path),isEmpty);
    expect(find.text(l.pageEditSaved),findsNothing);
  });

  testWidgets('ambiguous exact PATCH does not claim saved or send again; read-only review retains draft if read fails',(t)async {
    final h=await fixture();final l=await english();
    h.backend.on('PATCH',path,(_)=>FakeBackend.json(page(phone:changedPhone),200));
    await open(t,h);await t.enterText(phoneField,newPhone);await t.tap(save);await t.pumpAndSettle();
    expect(find.text(l.pageEditReviewUnconfirmed),findsOneWidget);
    expect(t.widget<FilledButton>(save).onPressed,isNull);expect(find.text(l.pageEditSaved),findsNothing);
    h.backend.on('GET',path,(_)=>FakeBackend.json({'error':{'code':'DEPENDENCY_UNAVAILABLE','message':'Unavailable'}},503));
    await t.tap(find.text(l.pageEditReviewRefresh));await t.pumpAndSettle();
    expect(find.text(l.pageEditReviewReadFailed),findsOneWidget);
    expect(t.widget<TextFormField>(phoneField).controller!.text,newPhone);
    h.backend.on('GET',path,(_)=>page(phone:newPhone));
    await t.tap(find.text(l.pageEditReviewRefresh));await t.pumpAndSettle();
    expect(find.text('Open editor'),findsOneWidget);expect(h.backend.calls('PATCH',path),hasLength(1));
    expect(find.text(l.pageEditSaved),findsNothing);
  });

  testWidgets('definite field validation is editable correction, not ambiguous review',(t)async {
    final h=await fixture();final l=await english();
    h.backend.on('PATCH',path,(_)=>FakeBackend.json({'error':{'code':'VALIDATION_FAILED','message':'Invalid',
      'details':[{'field':'contactPhone','code':'INVALID','message':'Bad phone'}]}},400));
    await open(t,h);await t.enterText(phoneField,newPhone);await t.tap(save);await t.pumpAndSettle();
    expect(find.text(l.pageEditPhoneInvalid),findsOneWidget);
    expect(find.text(l.pageEditReviewUnconfirmed),findsNothing);
    expect(t.widget<FilledButton>(save).onPressed,isNotNull);
    h.backend.on('PATCH',path,(_)=>page(phone:changedPhone));
    await t.enterText(phoneField,changedPhone);await t.tap(save);await t.pumpAndSettle();
    expect(find.text('Open editor'),findsOneWidget);expect(h.backend.calls('PATCH',path),hasLength(2));
  });

  testWidgets('unknown future CTA is not silently cleared by a contact-only edit',(t)async {
    final current={...page(),'ctaType':'FUTURE_ACTION'};final h=await fixture(current:current);
    h.backend.on('PATCH',path,(r){
      expect(jsonDecode(r.body),{'contactPhone':newPhone});return {...current,'contactPhone':newPhone};
    });
    await open(t,h);await t.enterText(phoneField,newPhone);await t.tap(save);await t.pumpAndSettle();
    expect(find.text('Open editor'),findsOneWidget);expect(h.backend.calls('PATCH',path),hasLength(1));
  });

  testWidgets('old credential preflight retires input and never dispatches replacement owner', (t)async {
    final h=await fixture();await open(t,h);await t.enterText(phoneField,newPhone);
    final delayed=Completer<http.Response>();h.backend.on('GET',path,(_)=>delayed.future);
    await t.tap(save);await t.pump();await t.pump(const Duration(milliseconds:50));
    expect(h.backend.calls('GET',path),hasLength(2));
    await replace(h);await t.pumpAndSettle();
    delayed.complete(FakeBackend.json(page(),200));await t.pumpAndSettle();
    expect(find.text(newPhone),findsNothing);expect(save,findsNothing);expect(h.backend.calls('PATCH',path),isEmpty);
  });

  testWidgets('late old PATCH success not adopted after owner change',(t)async {
    final h=await fixture();final l=await english();final delayed=Completer<http.Response>();
    h.backend.on('PATCH',path,(_)=>delayed.future);await open(t,h);
    await t.enterText(phoneField,newPhone);await t.tap(save);await t.pump();await t.pump(const Duration(milliseconds:100));
    expect(h.backend.calls('PATCH',path),hasLength(1));
    await replace(h);await t.pumpAndSettle();
    delayed.complete(FakeBackend.json(page(phone:newPhone),200));await t.pumpAndSettle();
    expect(find.text(newPhone),findsNothing);expect(find.text(l.pageEditSaved),findsNothing);
    expect(h.backend.calls('PATCH',path),hasLength(1));
  });
}
