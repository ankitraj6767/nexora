import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:nexora_mobile/src/core/api_client.dart';
import 'package:nexora_mobile/src/core/realtime_client.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/models/presence.dart';
import 'package:nexora_mobile/src/services/message_service.dart';
import 'package:nexora_mobile/src/services/presence_service.dart';

import 'support/fake_storage.dart';
import 'support/harness.dart';

/// The presence heartbeat follows the app's lifecycle: beating only while signed in **and** foregrounded,
/// signing presence off when the app goes to the background, and never sending a beat the socket's own
/// ping would duplicate. Run under `testWidgets` so the 25-second timer runs on fake time.
void main() {
  late List<http.Request> requests;
  late Map<String, dynamic> presenceAnswer;

  PresenceService build() {
    requests = [];
    presenceAnswer = {};
    final api = NexoraApiClient(
      tokenStore: TokenStore(inMemorySecureStorage({
        'nx_access_token': 'access',
        'nx_refresh_token': 'refresh',
      })),
      httpClient: MockClient((request) async {
        requests.add(request);
        if (request.url.path == '/api/v1/presence/query') {
          return http.Response(jsonEncode(presenceAnswer), 200,
              headers: {'content-type': 'application/json'});
        }
        return http.Response('', 204);
      }),
    );
    // Never started, so never ready: every beat has to go over HTTP.
    final realtime = RealtimeClient(api: api, connect: (_) => SilentSocket());
    final presence = PresenceService(messages: MessageService(api), realtime: realtime);
    addTearDown(() {
      presence.dispose();
      realtime.dispose();
    });
    return presence;
  }

  int beats() => requests.where((r) => r.method == 'POST' && r.url.path == '/api/v1/presence/heartbeat').length;
  int signOffs() => requests.where((r) => r.method == 'DELETE' && r.url.path == '/api/v1/presence').length;

  testWidgets('beats on sign-in and then every 25 seconds while foregrounded', (tester) async {
    final presence = build();
    expect(presence.beating, isFalse);

    presence.setSignedIn(true);
    await tester.pump();
    expect(presence.beating, isTrue);
    expect(beats(), 1, reason: 'the first beat is immediate, not 25 seconds late');

    await tester.pump(const Duration(seconds: 25));
    await tester.pump(const Duration(seconds: 25));
    expect(beats(), 3);
    presence.setSignedIn(false);
  });

  testWidgets('backgrounding stops the beat and signs presence off once', (tester) async {
    final presence = build();
    presence.setSignedIn(true);
    await tester.pump();

    presence.onBackground();
    presence.onBackground(); // a second hide is not a second sign-off
    await tester.pump();
    expect(presence.beating, isFalse);
    expect(signOffs(), 1);

    final before = beats();
    await tester.pump(const Duration(minutes: 2));
    expect(beats(), before, reason: 'nothing is sent while in the background');

    presence.onForeground();
    await tester.pump();
    expect(presence.beating, isTrue);
    expect(beats(), before + 1, reason: 'back in front: online again straight away');
    presence.setSignedIn(false);
  });

  testWidgets('signed out, nothing beats and nothing is signed off', (tester) async {
    final presence = build();
    presence.onBackground();
    presence.onForeground();
    await tester.pump(const Duration(minutes: 1));
    expect(requests, isEmpty);

    presence.setSignedIn(true);
    await tester.pump();
    presence.setSignedIn(false);
    final sent = requests.length;
    await tester.pump(const Duration(minutes: 1));
    expect(requests.length, sent, reason: 'the timer stops with the session');
    expect(signOffs(), 0, reason: 'there is no session left to authenticate a sign-off');
  });

  testWidgets('a service built without a heartbeat tracks state but sends nothing', (tester) async {
    final api = NexoraApiClient(
      tokenStore: TokenStore(inMemorySecureStorage(<String, String>{})),
      httpClient: MockClient((request) async {
        fail('no request expected: ${request.method} ${request.url.path}');
      }),
    );
    final realtime = RealtimeClient(api: api, connect: (_) => SilentSocket());
    final presence = PresenceService(messages: MessageService(api), realtime: realtime, heartbeat: false);
    presence.setSignedIn(true);
    await tester.pump(const Duration(minutes: 1));
    expect(presence.beating, isTrue);
    presence.onBackground();
    await tester.pump();
    presence.dispose();
    await realtime.dispose();
  });

  testWidgets('query caches what the server lets the viewer see, hidden included', (tester) async {
    final presence = build();
    presenceAnswer = {
      'u-online': {'online': true, 'lastSeen': '2025-01-01T10:00:00Z', 'visible': true},
      'u-hidden': {'online': false, 'lastSeen': null, 'visible': false},
    };
    var notified = 0;
    presence.addListener(() => notified++);

    final answers = await presence.query(['u-online', 'u-hidden', 'u-online']);
    expect(answers['u-online']!.online, isTrue);
    expect(presence.of('u-hidden'), Presence.hidden);
    expect(presence.of('u-hidden')!.hasSignal, isFalse, reason: 'nothing to render, not "offline"');
    expect(notified, 1);
    final body = jsonDecode(requests.single.body) as Map<String, dynamic>;
    expect(body['userIds'], ['u-online', 'u-hidden'], reason: 'deduplicated before asking');
  });
}
