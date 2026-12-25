import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/config/environment.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/about_screen.dart';

import 'support/harness.dart';

const devices = '/api/v1/notifications/devices';

void main() {
  testWidgets('unconfigured local build honestly identifies push setup without asking permission', (tester) async {
    final h = TestHarness();
    await h.boot();
    final before = h.push.prompts.length;
    await pumpScreen(tester,h,const AboutScreen());
    await tester.pumpAndSettle();
    final l10n=await english();
    expect(find.text(Environment.pushConfigured ? l10n.aboutScreenPushConfiguredNote : l10n.aboutScreenPushNote),findsOneWidget);
    expect(h.push.prompts,hasLength(before));
    expect(h.backend.calls('PUT',devices),isEmpty);
  });

  testWidgets('own actual synthetic registration receipt is distinguished from delivery and retired on credentials', (tester) async {
    final h = TestHarness();
    await h.boot();
    h.push.grant=true;
    h.backend.on('PUT',devices,(_) => {
      'id':'00000000-0000-4000-8000-000000000123','provider':'FCM','platform':'android',
    });
    await h.services.push.register(prompt:true);
    expect(h.services.push.registered,isNotNull);
    final requests=h.backend.calls('PUT',devices).length;
    await pumpScreen(tester,h,const AboutScreen());
    await tester.pumpAndSettle();
    final l10n=await english();
    expect(find.text(l10n.aboutScreenPushRegisteredNote),findsOneWidget);
    expect(h.backend.calls('PUT',devices),hasLength(requests));
    await h.services.api.setTokens(const TokenPair(accessToken:'replacement-about',refreshToken:'replacement-about-r'));
    h.backend.on('GET','/api/v1/users/me',(_) => {...viewerProfile,'userId':'replacement-about-owner'});
    await h.services.session.refreshProfile();
    await tester.pumpAndSettle();
    expect(find.text(l10n.aboutScreenPushRegisteredNote),findsNothing);
    expect(find.text(Environment.pushConfigured ? l10n.aboutScreenPushConfiguredNote : l10n.aboutScreenPushNote),findsOneWidget);
  });
}
