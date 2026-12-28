import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:nexora_mobile/src/core/api_client.dart';
import 'package:nexora_mobile/src/core/local_store.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/delete_account_screen.dart';
import 'package:nexora_mobile/src/services/auth_service.dart';
import 'package:nexora_mobile/src/services/session_controller.dart';

import 'support/fake_storage.dart';
import 'support/harness.dart';

const _path = '/api/v1/users/me/deactivate';
const _status = '/api/v1/users/me/deletion-status';
const _receipt = {'sessionsEnded': 2, 'signedOutEverywhere': true};

Future<void> _open(WidgetTester t, TestHarness h) async {
  h.backend.on('GET', _status, (_) => {'state': 'NONE'});
  await h.boot();
  await pumpScreen(t, h, const DeleteAccountScreen());
  await t.pumpAndSettle();
}

Future<void> _confirm(WidgetTester t) async {
  final l = await english();
  await t.tap(find.text(l.settingsDeactivate));
  for (var i = 0; i < 10; i++) {
    await t.pump(const Duration(milliseconds: 50));
  }
  expect(
    find.widgetWithText(AlertDialog, l.deleteAccountScreenDeactivateTitle),
    findsOneWidget,
  );
  expect(find.byType(TextField), findsNothing);
  await t.tap(find.widgetWithText(TextButton, l.settingsDeactivate));
  await t.pump();
}

void main() {
  test(
    'only exact current native deactivation 200 confirms revocation, no password or replay',
    () async {
      final h = TestHarness();
      await h.boot();
      for (final result in [
        _receipt,
        {'sessionsEnded': 0, 'signedOutEverywhere': true},
        FakeBackend.json(_receipt, 202),
        FakeBackend.json(_receipt, 206),
        {'sessionsEnded': -1, 'signedOutEverywhere': true},
        {'sessionsEnded': 1.5, 'signedOutEverywhere': true},
        {'sessionsEnded': 2147483648, 'signedOutEverywhere': true},
        {'sessionsEnded': 2, 'signedOutEverywhere': false},
        {'signedOutEverywhere': true},
        FakeBackend.json({}, 401),
      ].indexed) {
        h.backend.on('POST', _path, (_) => result.$2);
        expect(await h.services.account.deactivate(), result.$1 < 2);
      }
      expect(h.backend.calls('POST', _path), hasLength(10));
      for (final r in h.backend.calls('POST', _path)) {
        expect(r.body, isEmpty);
        expect(r.followRedirects, isFalse);
      }
      expect(h.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
      expect(h.backend.calls('POST', '/api/v1/auth/logout'), isEmpty);
    },
  );

  testWidgets(
    'exact confirmed action clears current local credentials without another server logout',
    (t) async {
      final h = TestHarness();
      h.backend.on('POST', _path, (_) => _receipt);
      await _open(t, h);
      await _confirm(t);
      await t.pumpAndSettle();
      expect(h.services.session.status, AuthStatus.signedOut);
      expect(h.services.api.hasSession, isFalse);
      expect(h.storage.containsKey('nx_access_token'), isFalse);
      expect(h.backend.calls('POST', _path), hasLength(1));
      expect(h.backend.calls('POST', '/api/v1/auth/logout'), isEmpty);
      expect(h.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
    },
  );

  testWidgets('unconfirmed action locks review without clearing or repeating', (
    t,
  ) async {
    final h = TestHarness();
    h.backend.on('POST', _path, (_) => FakeBackend.json(_receipt, 202));
    await _open(t, h);
    await _confirm(t);
    await t.pumpAndSettle();
    final l = await english();
    expect(
      find.text(l.deleteAccountScreenDeactivateUnconfirmed),
      findsOneWidget,
    );
    expect(find.text(l.settingsDeactivate), findsNothing);
    expect(find.text(l.settingsDelete), findsNothing);
    expect(h.services.api.hasSession, isTrue);
    expect(h.backend.calls('POST', _path), hasLength(1));
    expect(h.backend.calls('POST', '/api/v1/auth/logout'), isEmpty);
  });

  testWidgets(
    'held exact receipt after owner replacement cannot clear replacement credentials',
    (t) async {
      final h = TestHarness(), held = Completer<Object?>();
      h.backend.on('POST', _path, (_) => held.future);
      await _open(t, h);
      await _confirm(t);
      expect(h.backend.calls('POST', _path), hasLength(1));
      h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'replacement'},
      );
      await h.services.session.adoptSession(
        const TokenPair(
          accessToken: 'replacement-access',
          refreshToken: 'replacement-refresh',
        ),
      );
      held.complete(_receipt);
      await t.pumpAndSettle();
      expect(h.services.session.profileCacheOwner, 'replacement');
      expect(h.services.api.tokens?.accessToken, 'replacement-access');
      expect(h.storage['nx_access_token'], 'replacement-access');
      expect(h.backend.calls('POST', '/api/v1/auth/logout'), isEmpty);
    },
  );

  test(
    'failed secure clear remains blocked and no false signed-out receipt',
    () async {
      final local = {
        'nx_access_token': 'synthetic-access',
        'nx_refresh_token': 'synthetic-refresh',
      };
      final storage = inMemorySecureStorage(local);
      final backend = FakeBackend();
      final api = NexoraApiClient(
        tokenStore: TokenStore(storage),
        httpClient: backend.client,
      );
      final session = SessionController(
        api: api,
        auth: AuthService(api),
        store: LocalStore(storage),
      );
      await session.bootstrap();
      final owner = session.profileCacheOwner!;
      when(
        () => storage.delete(key: 'nx_access_token'),
      ).thenThrow(PlatformException(code: 'synthetic-unavailable'));
      await session.retireConfirmedDeactivation(
        owner: owner,
        generation: api.sessionGeneration,
        epoch: api.credentialEpoch,
      );
      expect(session.status, AuthStatus.storageUnavailable);
      expect(session.me, isNull);
      expect(api.hasSession, isFalse);
      expect(session.storageFailure, StorageFailure.other);
      expect(backend.calls('POST', '/api/v1/auth/logout'), isEmpty);
    },
  );

  test(
    'concurrent replacement waits current cleanup; old finish cannot retire new actor',
    () async {
      final local = {
        'nx_access_token': 'synthetic-access',
        'nx_refresh_token': 'synthetic-refresh',
      };
      final storage = inMemorySecureStorage(local);
      final backend = FakeBackend();
      final api = NexoraApiClient(
        tokenStore: TokenStore(storage),
        httpClient: backend.client,
      );
      final session = SessionController(
        api: api,
        auth: AuthService(api),
        store: LocalStore(storage),
      );
      await session.bootstrap();
      final owner = session.profileCacheOwner!, held = Completer<void>();
      when(() => storage.delete(key: 'nx_access_token')).thenAnswer((_) async {
        await held.future;
        local.remove('nx_access_token');
      });
      final clearing = session.retireConfirmedDeactivation(
        owner: owner,
        generation: api.sessionGeneration,
        epoch: api.credentialEpoch,
      );
      backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'new-owner'},
      );
      final replacement = session.adoptSession(
        const TokenPair(accessToken: 'new-access', refreshToken: 'new-refresh'),
      );
      held.complete();
      await clearing;
      await replacement;
      expect(session.profileCacheOwner, 'new-owner');
      expect(local['nx_access_token'], 'new-access');
      expect(session.status, AuthStatus.signedIn);
    },
  );
}
