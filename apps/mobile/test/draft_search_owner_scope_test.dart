import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:nexora_mobile/src/core/local_store.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/services/discovery_service.dart';

import 'support/harness.dart';

import 'support/fake_storage.dart';

void main() {
  test('a delayed ordinary draft write may not land after retiring the session', () async {
    final data = <String,String>{};
    final storage = inMemorySecureStorage(data);
    final started = Completer<void>();
    final release = Completer<void>();
    when(() => storage.write(key: 'nx_composer_draft', value: any(named: 'value')))
        .thenAnswer((call) async {
      started.complete();
      await release.future;
      data['nx_composer_draft'] = call.namedArguments[const Symbol('value')] as String;
    });
    final store = LocalStore(storage);
    final write = store.writeDraft({'body':'fictional private draft'}, viewerId: 'owner-a', generation: store.privatePageGeneration);
    await started.future;
    final retired = store.clearSessionScoped();
    await Future<void>.delayed(Duration.zero);
    release.complete();
    await Future.wait([write, retired]);
    expect(await store.readDraft(viewerId: 'owner-a'), isNull);
  });

  test('owner-tagged content never falls back to legacy or another account', () async {
    final data = <String,String>{
      'nx_composer_draft': '{"body":"unowned old draft"}',
      'nx_recent_searches': '["unowned old search"]',
    };
    final store = LocalStore(inMemorySecureStorage(data));
    expect(await store.readDraft(viewerId: 'owner-b'), isNull);
    expect(await store.readRecentSearches(viewerId: 'owner-b'), isEmpty);
    final generation = store.privatePageGeneration;
    await store.writeDraft({'body':'owner-a draft'}, viewerId:'owner-a', generation:generation);
    await store.writeRecentSearches(['owner-a search'], viewerId:'owner-a', generation:generation);
    expect(await store.readDraft(viewerId:'owner-a'), {'body':'owner-a draft'});
    expect(await store.readRecentSearches(viewerId:'owner-a'), ['owner-a search']);
    expect(await store.readDraft(viewerId:'owner-b'), isNull);
    expect(await store.readRecentSearches(viewerId:'owner-b'), isEmpty);
    await store.clearSessionScoped();
    await store.writeDraft({'body':'old delayed draft'},viewerId:'owner-a',generation:generation);
    await store.writeRecentSearches(['old delayed search'],viewerId:'owner-a',generation:generation);
    expect(await store.readDraft(viewerId:'owner-a'), isNull);
    expect(await store.readRecentSearches(viewerId:'owner-a'), isEmpty);
  });

  test('a retired search clear does not send DELETE with replacement credentials', () async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    await h.boot();
    final data = <String,String>{};
    final storage = inMemorySecureStorage(data);
    final started = Completer<void>();
    final release = Completer<void>();
    when(() => storage.write(key: 'nx_recent_searches', value: any(named: 'value')))
        .thenAnswer((call) async {
      started.complete();
      await release.future;
      data['nx_recent_searches'] = call.namedArguments[const Symbol('value')] as String;
    });
    final local = LocalStore(storage);
    final discovery = DiscoveryService(h.services.api, local, () => h.services.session.profileCacheOwner);
    final clear = discovery.clearRecentSearches();
    await started.future;
    await h.services.api.setTokens(const TokenPair(
      accessToken:'replacement-account-access',refreshToken:'replacement-account-refresh',
    ));
    h.backend.on('GET','/api/v1/users/me',(_) => {...viewerProfile,'userId':'owner-b'});
    await h.services.session.refreshProfile();
    release.complete();
    await clear;
    expect(h.backend.calls('DELETE','/api/v1/search/recent'),isEmpty);
    expect(await local.readRecentSearches(viewerId:'owner-b'),isEmpty);
  });
}
