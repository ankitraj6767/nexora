import 'dart:async';
import 'dart:ui' show SemanticsAction;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:nexora_mobile/src/app.dart';
import 'package:nexora_mobile/src/core/api_client.dart';
import 'package:nexora_mobile/src/core/local_store.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/services/auth_service.dart';
import 'package:nexora_mobile/src/services/services.dart';
import 'package:nexora_mobile/src/services/session_controller.dart';

import 'support/fake_storage.dart';
import 'support/harness.dart';

void main() {
  test('only exact closed secure-store failures may be classified', () {
    expect(
      StorageFailure.classify(MissingPluginException('synthetic detail')),
      StorageFailure.pluginUnavailable,
    );
    for (final (status, expected) in [
      (-34018, StorageFailure.entitlement),
      (-25308, StorageFailure.interactionUnavailable),
      (-25300, StorageFailure.other),
    ]) {
      expect(
        StorageFailure.classify(
          PlatformException(
            code: 'Unexpected security result code',
            details: status,
            message: 'synthetic private detail',
          ),
        ),
        expected,
      );
    }
    expect(
      StorageFailure.classify(
        PlatformException(
          code: 'Unexpected security result code',
          details: '-34018',
        ),
      ),
      StorageFailure.other,
    );
    expect(
      StorageFailure.classify(
        PlatformException(code: 'unknown', details: -34018),
      ),
      StorageFailure.other,
    );
    expect(
      StorageFailure.classify(StateError('synthetic')),
      StorageFailure.other,
    );
  });

  test(
    'failed secure read blocks identity and retry validates saved session',
    () async {
      final data = {
        'nx_access_token': 'fixture',
        'nx_refresh_token': 'fixture-refresh',
      };
      final storage = inMemorySecureStorage(data);
      var failed = true;
      when(() => storage.read(key: 'nx_access_token')).thenAnswer((_) async {
        if (failed) {
          throw PlatformException(code: 'fixture-storage-unavailable');
        }
        return data['nx_access_token'];
      });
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
      expect(session.status, AuthStatus.storageUnavailable);
      expect(session.storageFailure, StorageFailure.other);
      expect(session.me, isNull);
      expect(api.hasSession, isFalse);
      expect(data, hasLength(2));
      expect(backend.requests, isEmpty);
      await session.retryValidation();
      expect(session.status, AuthStatus.storageUnavailable);
      expect(session.storageFailure, StorageFailure.other);
      expect(backend.requests, isEmpty);
      expect(data, hasLength(2));
      failed = false;
      await session.retryValidation();
      expect(session.status, AuthStatus.signedIn);
      expect(session.storageFailure, isNull);
      expect(session.isValidated, isTrue);
      expect(backend.calls('GET', '/api/v1/users/me'), hasLength(1));
      expect(data['nx_access_token'], 'fixture');
    },
  );

  test('delayed failed read cannot retire newly adopted session', () async {
    final data = <String, String>{};
    final storage = inMemorySecureStorage(data);
    final entered = Completer<void>();
    final delayed = Completer<String?>();
    when(() => storage.read(key: 'nx_access_token')).thenAnswer((_) {
      entered.complete();
      return delayed.future;
    });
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
    final old = session.bootstrap();
    await entered.future;
    await session.adoptSession(
      const TokenPair(accessToken: 'new', refreshToken: 'new-refresh'),
    );
    delayed.completeError(
      PlatformException(code: 'fixture-storage-unavailable'),
    );
    await old;
    expect(api.tokens?.accessToken, 'new');
    expect(session.status, AuthStatus.signedIn);
    expect(session.isValidated, isTrue);
    expect(data['nx_refresh_token'], 'new-refresh');
  });

  testWidgets(
    'secure storage failure has retry only; verified absence reaches accessible welcome and empty sign-in',
    (tester) async {
      tester.view.physicalSize = const Size(393, 852);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final semantics = tester.ensureSemantics();
      try {
        final data = <String, String>{};
        final storage = inMemorySecureStorage(data);
        Object? failure = MissingPluginException('synthetic private detail');
        when(() => storage.read(key: 'nx_access_token')).thenAnswer((_) async {
          if (failure != null) throw failure;
          return null;
        });
        final backend = FakeBackend(signedIn: false);
        final services = Services.create(
          httpClient: backend.client,
          secureStorage: storage,
          pushPlatform: FakePushPlatform(),
          connectivity: FakeConnectivity(),
          realtimeConnect: (_) => SilentSocket(),
          analyticsTimers: false,
          presenceHeartbeat: false,
        );
        await tester.pumpWidget(NexoraApp(services: services));
        await tester.pumpAndSettle();
        final l10n = await english();
        expect(find.text(l10n.splashStorageUnavailableTitle), findsOneWidget);
        expect(
          find.bySemanticsIdentifier('nexora-storage-plugin-unavailable'),
          findsOneWidget,
        );
        expect(find.text(l10n.welcomeCreateAccount), findsNothing);
        expect(find.text(l10n.splashSignOutInstead), findsNothing);
        expect(backend.calls('GET', '/api/v1/users/me'), isEmpty);
        for (final (error, identifier) in [
          (
            PlatformException(
              code: 'Unexpected security result code',
              details: -34018,
              message: 'synthetic private detail',
            ),
            'nexora-storage-entitlement',
          ),
          (
            PlatformException(
              code: 'Unexpected security result code',
              details: -25308,
            ),
            'nexora-storage-interaction-unavailable',
          ),
          (
            PlatformException(code: 'unknown', details: -34018),
            'nexora-storage-other',
          ),
        ]) {
          failure = error;
          await tester.tap(find.text(l10n.actionRetry));
          await tester.pumpAndSettle();
          expect(find.text(l10n.splashStorageUnavailableTitle), findsOneWidget);
          expect(find.bySemanticsIdentifier(identifier), findsOneWidget);
          expect(find.text('synthetic private detail'), findsNothing);
          expect(find.text(l10n.welcomeCreateAccount), findsNothing);
          expect(find.text(l10n.splashSignOutInstead), findsNothing);
          expect(backend.calls('GET', '/api/v1/users/me'), isEmpty);
        }
        failure = null;
        await tester.tap(find.text(l10n.actionRetry));
        await tester.pumpAndSettle();
        expect(services.session.status, AuthStatus.signedOut);
        expect(services.session.storageFailure, isNull);
        expect(
          find.bySemanticsIdentifier('nexora-storage-other'),
          findsNothing,
        );
        final create = find.bySemanticsLabel(l10n.welcomeCreateAccount);
        final signIn = find.bySemanticsLabel(l10n.welcomeSignIn);
        for (final finder in [create, signIn]) {
          expect(finder, findsOneWidget);
          final node = tester.getSemantics(finder).getSemanticsData();
          expect(node.flagsCollection.isButton, isTrue);
          expect(node.hasAction(SemanticsAction.tap), isTrue);
        }
        expect(
          find
              .widgetWithText(FilledButton, l10n.welcomeCreateAccount)
              .hitTestable(),
          findsOneWidget,
        );
        expect(
          find.widgetWithText(OutlinedButton, l10n.welcomeSignIn).hitTestable(),
          findsOneWidget,
        );
        await tester.tap(signIn);
        await tester.pumpAndSettle();
        expect(find.text(l10n.authSignIn), findsOneWidget);
        expect(find.text(l10n.authEmailOrHandle), findsOneWidget);
        expect(find.text(l10n.authPassword), findsOneWidget);
        final fields = tester
            .widgetList<EditableText>(find.byType(EditableText))
            .toList();
        expect(fields, hasLength(2));
        expect(fields.every((field) => field.controller.text.isEmpty), isTrue);
        expect(fields.where((field) => field.obscureText), hasLength(1));
        expect(backend.calls('GET', '/api/v1/users/me'), isEmpty);
      } finally {
        semantics.dispose();
      }
    },
  );
}
