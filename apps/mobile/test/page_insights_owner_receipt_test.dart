import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/pages/page_insights_screen.dart';

import 'page_detail_owner_receipt_test.dart' show id, otherId, path, page, fixture, replace;
import 'support/harness.dart';

final insightsPath='$path/insights';

Map<String,Object?> insight({String target=id,int days=30,int count=918,int gain=7}) {
  final from=DateTime.utc(2026,11,1);
  return {'pageId':target,'from':from.toIso8601String(),
    'to':from.add(Duration(days:days)).toIso8601String(),'followerCount':count,
    'followersGained':gain,'netGrowthOnly':true,
    'series':[for(var i=0;i<days;i++) {'date':from.add(Duration(days:i)).toIso8601String().substring(0,10),'gained':i==0?gain:0}]};
}

void main() {
  test('exact UTC period and daily surviving follower sum, reject missing or fabricated values',() async {
    final h=await fixture();
    h.backend.on('GET',insightsPath,(r) {
      expect(r.url.queryParameters['days'],'30');return insight();
    });
    final view=await h.services.pages.insights(id);
    expect(view.followerCount,918);expect(view.followersGained,7);expect(view.series.length,30);
    expect(view.series.first.value,7);expect(view.series.last.value,0);
    for(final invalid in [
      {...insight(),'pageId':otherId}, {...insight()}..remove('followerCount'),
      {...insight(),'followersGained':8}, {...insight(),'netGrowthOnly':false},
      {...insight(),'from':'2026-11-01'}, {...insight(),'series':<Object>[]},
      insight(days:29),
    ]) {
      h.backend.on('GET',insightsPath,(_)=>invalid);
      await expectLater(h.services.pages.insights(id),throwsA(isA<FormatException>()));
    }
    h.backend.on('GET',insightsPath,(_)=>FakeBackend.json(insight(),206));
    await expectLater(h.services.pages.insights(id),throwsA(anything));
  });

  testWidgets('actual native insights for current analyst shows real count and surviving additions, not fake post/reach metrics',(t) async {
    final h=await fixture(current:page(role:'ANALYST'));
    h.backend.on('GET',insightsPath,(_)=>insight());
    final l=await english();
    await pumpScreen(t,h,const PageInsightsScreen(pageId:id));await t.pumpAndSettle();
    expect(find.text('918'),findsOneWidget);expect(find.text('7'),findsOneWidget);
    expect(find.text(l.pageInsightsSurvivingGained),findsOneWidget);
    expect(find.text(l.pageInsightsSurvivingExplanation),findsOneWidget);
    expect(find.text(l.profilePosts),findsNothing);expect(find.text(l.pageInsightsReach),findsNothing);
    final daily=find.text(l.pageInsightsDailyValues);
    await t.ensureVisible(daily);await t.tap(daily);await t.pumpAndSettle();
    expect(find.text('7'),findsWidgets);
    expect(h.backend.calls('GET',insightsPath),hasLength(1));
  });

  testWidgets('no current role bars private insights read; forbidden separate from malformed or unavailable',(t) async {
    final h=await fixture(current:page(role:null));final l=await english();
    h.backend.on('GET',insightsPath,(_)=>insight());
    await pumpScreen(t,h,const PageInsightsScreen(pageId:id));await t.pumpAndSettle();
    expect(find.text(l.pageInsightsDeniedTitle),findsOneWidget);
    expect(h.backend.calls('GET',insightsPath),isEmpty);
    h.backend.on('GET',path,(_)=>page(role:'EDITOR'));
    h.backend.on('GET',insightsPath,(_)=>FakeBackend.json({'error':{'code':'FORBIDDEN','message':'Not allowed'}},403));
    await t.tap(find.text(l.actionRetry));await t.pumpAndSettle();
    expect(find.text(l.pageInsightsDeniedTitle),findsOneWidget);
    h.backend.on('GET',insightsPath,(_)=>{'pageId':id});
    await t.tap(find.text(l.actionRetry));await t.pumpAndSettle();
    expect(find.text(l.pageInsightsDeniedTitle),findsNothing);
    expect(find.text('918'),findsNothing);expect(find.text(l.actionRetry),findsOneWidget);
  });

  testWidgets('old owner displayed metrics retire immediately; replacement non-role cannot read them',(t) async {
    final h=await fixture();final l=await english();
    h.backend.on('GET',insightsPath,(_)=>insight());
    await pumpScreen(t,h,const PageInsightsScreen(pageId:id));await t.pumpAndSettle();
    expect(find.text('918'),findsOneWidget);
    await replace(h);await t.pumpAndSettle();
    expect(find.text('918'),findsNothing);expect(find.text(l.pageInsightsDeniedTitle),findsOneWidget);
    expect(h.backend.calls('GET',insightsPath),hasLength(1));
  });

  testWidgets('late previous actor private insight response cannot cross account',(t) async {
    final h=await fixture();final l=await english();
    final delayed=Completer<http.Response>();
    h.backend.on('GET',insightsPath,(_)=>delayed.future);
    await pumpScreen(t,h,const PageInsightsScreen(pageId:id));await t.pump();await t.pump(const Duration(milliseconds:100));
    expect(h.backend.calls('GET',insightsPath),hasLength(1));
    await replace(h);await t.pumpAndSettle();
    delayed.complete(FakeBackend.json(insight(),200));await t.pumpAndSettle();
    expect(find.text('918'),findsNothing);expect(find.text(l.pageInsightsDeniedTitle),findsOneWidget);
    expect(h.backend.calls('GET',insightsPath),hasLength(1));
  });

  testWidgets('same screen target change ignores previous target and requires current identity',(t) async {
    final h=await fixture();
    h.backend.on('GET',insightsPath,(_)=>insight());
    h.backend.on('GET','/api/v1/pages/$otherId',(_)=>page(target:otherId,role:'EDITOR'));
    h.backend.on('GET','/api/v1/pages/$otherId/insights',(_)=>insight(target:otherId,count:271,gain:3));
    final target=ValueNotifier(id);addTearDown(target.dispose);
    await pumpScreen(t,h,ValueListenableBuilder(valueListenable:target,builder:(context,value,_)=>PageInsightsScreen(pageId:value)));
    await t.pumpAndSettle();expect(find.text('918'),findsOneWidget);
    target.value=otherId;await t.pumpAndSettle();
    expect(find.text('918'),findsNothing);expect(find.text('271'),findsOneWidget);
  });
}
