import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/connectivity.dart';

import 'support/harness.dart';

void main() {
  group('NetworkStatus', () {
    test('online only when the device and the API agree', () {
      final network = NetworkStatus();
      var changes = 0;
      network.addListener(() => changes++);
      network.reportDevice(false);
      expect(network.isOnline, isFalse);
      expect(network.deviceOffline, isTrue);
      network.reportApi(false);
      network.reportDevice(true);
      expect(network.isOnline, isFalse, reason: 'an interface is only a hint; the API still has to answer');
      network.reportApi(true);
      expect(network.isOnline, isTrue);
      expect(changes, 2);
    });

    test('a successful request proves the device has a route, whatever the plugin said', () {
      final network = NetworkStatus()..reportDevice(false);
      network.reportApi(false);
      network.reportApi(true);
      expect(network.isOnline, isTrue);
    });
  });

  testWidgets('losing the network shows the banner with the queue; regaining it drains', (tester) async {
    final harness = TestHarness();
    harness.backend
      ..on('GET', '/api/v1/feed', (_) => {'items': <Object>[], 'nextCursor': null})
      ..on('GET', '/api/v1/meta/status', (_) => {'ok': true})
      ..on('PUT', '/api/v1/reactions/POST/p1', (_) => {'total':1,'breakdown':{'LIKE':1},'ownReaction':'LIKE'});
    await bootApp(tester, harness);
    final l10n = await english();

    harness.connectivity.set(false);
    harness.backend.offline = true;
    await harness.services.outbox.enqueueReaction(targetType: 'POST', targetId: 'p1', reactionType: 'LIKE');
    await tester.pump();
    expect(find.text(l10n.networkOfflineWithQueue(1)), findsOneWidget);

    harness.backend.offline = false;
    harness.connectivity.set(true);
    for (var i = 0; i < 5; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
    // The regained interface probed the API and drained the outbox in the same breath.
    expect(harness.backend.calls('GET', '/api/v1/meta/status'), isNotEmpty);
    expect(harness.backend.calls('PUT', '/api/v1/reactions/POST/p1'), hasLength(1));
    expect(harness.services.outbox.pendingCount, 0);
    expect(find.text(l10n.networkOfflineWithQueue(1)), findsNothing);
  });
}
