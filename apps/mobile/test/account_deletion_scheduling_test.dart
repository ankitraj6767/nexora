import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/api_client.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/delete_account_screen.dart';
import 'package:nexora_mobile/src/services/account_service.dart';

import 'support/fake_storage.dart';
import 'support/harness.dart';

const _schedule = '/api/v1/users/me/deletion';
const _history = '/api/v1/users/me/data-requests';
const _status = '/api/v1/users/me/deletion-status';
const _none = {'state': 'NONE'};
const _open = {
  'state': 'OPEN',
  'request': {
    'requestId': _id,
    'phase': 'VERIFIED',
    'effectiveAt': _at,
    'cancellable': true,
  },
};
const _at = '2027-01-16T09:30:00.000012Z';
const _id = '11111111-1111-4111-8111-111111111111';
const _receipt = {'requestId': _id, 'effectiveAt': _at, 'deactivatedNow': true};

class _Wire extends http.BaseClient {
  final requests = <http.BaseRequest>[];
  late Future<http.StreamedResponse> Function(http.BaseRequest) reply;

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) {
    requests.add(request);
    return reply(request);
  }
}

http.StreamedResponse _response(
  int status,
  Object body, {
  Map<String, String> headers = const {
    'content-type': 'application/json',
    'x-request-id': 'fixture_0123',
  },
}) => http.StreamedResponse(
  Stream.value(utf8.encode(jsonEncode(body))),
  status,
  headers: headers,
);

void main() {
  late _Wire wire;
  late NexoraApiClient api;
  late AccountService account;

  group('scheduling wire', () {
    setUp(() async {
      wire = _Wire();
      api = NexoraApiClient(
        tokenStore: TokenStore(
          inMemorySecureStorage({
            'nx_access_token': 'fixture-access',
            'nx_refresh_token': 'fixture-refresh',
          }),
        ),
        httpClient: wire,
      );
      await api.restore();
      account = AccountService(api);
    });
    tearDown(() => api.dispose());

    void expectOneSchedule() {
      final request = wire.requests.single;
      expect(request.method, 'POST');
      expect(request.url.path, _schedule);
      expect(request.followRedirects, isFalse);
      expect(request.headers['Authorization'], 'Bearer fixture-access');
      expect(jsonDecode((request as http.Request).body), {
        'password': 'fixture-password',
      });
    }

    test(
      'only exact 202 and complete native JSON acknowledge scheduling',
      () async {
        wire.reply = (_) async => _response(202, _receipt);
        expect(
          await account.requestDeletion(password: 'fixture-password'),
          DateTime.parse(_at),
        );
        expectOneSchedule();
        expect(
          api.hasSession,
          isTrue,
          reason: 'no local sign-out or follow-up request',
        );
      },
    );

    for (final entry in <(int, Object)>[
      (200, _receipt),
      (206, _receipt),
      (307, _receipt),
      (202, <String, Object?>{}),
      (202, {..._receipt, 'deactivatedNow': false}),
      (202, {..._receipt, 'requestId': 'invalid'}),
      (202, {..._receipt, 'effectiveAt': '2027-02-31T09:30:00Z'}),
      (202, {..._receipt, 'effectiveAt': '2027-01-16T09:30:00+05:30'}),
      (401, <String, Object?>{}),
      (
        409,
        {
          'error': {'code': 'CONFLICT', 'requestId': 'fixture_0123'},
        },
      ),
      (499, <String, Object?>{}),
    ]) {
      test(
        'status and schema mismatch leave scheduling unconfirmed: $entry',
        () async {
          wire.reply = (_) async => _response(entry.$1, entry.$2);
          expect(
            await account.requestDeletion(password: 'fixture-password'),
            isNull,
          );
          expectOneSchedule();
          expect(api.hasSession, isTrue);
        },
      );
    }

    test('transport failure does not replay or read status/history', () async {
      wire.reply = (_) async =>
          throw http.ClientException('synthetic transport failure');
      expect(
        await account.requestDeletion(password: 'fixture-password'),
        isNull,
      );
      expectOneSchedule();
    });

    test(
      'canonical pre-write invalid credentials remains a definitive refusal',
      () async {
        wire.reply = (_) async => _response(401, {
          'error': {
            'code': 'INVALID_CREDENTIALS',
            'message': 'Synthetic refusal',
            'requestId': 'fixture_0123',
          },
        });
        await expectLater(
          account.requestDeletion(password: 'fixture-password'),
          throwsA(
            isA<ApiException>().having(
              (e) => e.code,
              'code',
              'INVALID_CREDENTIALS',
            ),
          ),
        );
        expectOneSchedule();
        expect(api.hasSession, isTrue);
      },
    );

    test('a chunked oversized body is fenced before decoding', () async {
      wire.reply = (_) async => http.StreamedResponse(
        Stream.fromIterable([
          utf8.encode(jsonEncode(_receipt)),
          List<int>.filled(1500, 32),
          List<int>.filled(1500, 32),
        ]),
        202,
        headers: const {'content-type': 'application/json'},
      );
      expect(
        await account.requestDeletion(password: 'fixture-password'),
        isNull,
      );
      expectOneSchedule();
    });

    test('oversized streamed receipt cancels its own subscription', () async {
      var cancelled = false;
      final stream = StreamController<List<int>>(
        onCancel: () {
          cancelled = true;
        },
      );
      wire.reply = (_) async => http.StreamedResponse(
        stream.stream,
        202,
        headers: const {'content-type': 'application/json'},
      );
      final result = account.requestDeletion(password: 'fixture-password');
      stream.add(utf8.encode(jsonEncode(_receipt)));
      stream.add(List<int>.filled(2048, 32));
      expect(await result, isNull);
      expect(cancelled, isTrue);
      await stream.close();
      expectOneSchedule();
    });

    test(
      'an exact receipt is discarded if the initiating session was retired',
      () async {
        final dispatched = Completer<void>();
        final response = Completer<http.StreamedResponse>();
        wire.reply = (_) {
          dispatched.complete();
          return response.future;
        };
        final action = account.requestDeletion(password: 'fixture-password');
        await dispatched.future;
        await api.setTokens(
          const TokenPair(
            accessToken: 'new-fixture',
            refreshToken: 'refresh-new',
          ),
        );
        response.complete(_response(202, _receipt));
        expect(await action, isNull);
        expectOneSchedule();
        expect(api.tokens?.accessToken, 'new-fixture');
      },
    );

    test(
      'altered or partial native-looking refusals do not unlock scheduling',
      () async {
        for (final headers in [
          {'content-type': 'application/json'},
          {'content-type': 'application/json', 'x-request-id': 'other_0123'},
          {
            'content-type': 'application/json',
            'x-request-id': 'fixture_0123',
            'content-range': 'bytes 0-47/100',
          },
        ]) {
          wire.requests.clear();
          wire.reply = (_) async => _response(401, {
            'error': {
              'code': 'INVALID_CREDENTIALS',
              'requestId': 'fixture_0123',
            },
          }, headers: headers);
          expect(
            await account.requestDeletion(password: 'fixture-password'),
            isNull,
          );
          expectOneSchedule();
        }
      },
    );

    test(
      'obviously invalid password is rejected before any network request',
      () async {
        await expectLater(
          account.requestDeletion(password: '   '),
          throwsA(
            isA<ApiException>().having(
              (e) => e.code,
              'code',
              'VALIDATION_FAILED',
            ),
          ),
        );
        expect(wire.requests, isEmpty);
      },
    );
  });

  // The confirmation is modal, but the mounted settings screen intentionally
  // animates its busy indicator until the result. Wait for the specific control
  // or receipt instead of requiring every widget to stop scheduling frames.
  Future<void> pumpUntilVisible(WidgetTester tester, Finder target) async {
    final visible = target.hitTestable();
    for (var step = 0; step < 20; step++) {
      await tester.pump(const Duration(milliseconds: 50));
      if (visible.evaluate().length == 1) return;
    }
    expect(visible, findsOneWidget);
  }

  Future<void> submit(WidgetTester tester) async {
    final l10n = await english();
    final action = find.text(l10n.settingsDelete);
    final confirmDialog = find.widgetWithText(
      AlertDialog,
      l10n.deleteAccountScreenDeleteTitle,
    );
    final passwordDialog = find.widgetWithText(
      AlertDialog,
      l10n.deleteAccountScreenConfirmTitle,
    );
    final continueButton = find.widgetWithText(
      TextButton,
      l10n.deleteAccountScreenContinue,
    );
    final confirm = find.descendant(
      of: confirmDialog,
      matching: continueButton,
    );
    final password = find.descendant(
      of: passwordDialog,
      matching: find.byType(TextField),
    );
    final submitPassword = find.descendant(
      of: passwordDialog,
      matching: continueButton,
    );

    await tester.ensureVisible(action);
    await tester.tap(action);
    await pumpUntilVisible(tester, confirm);
    await tester.tap(confirm);
    await pumpUntilVisible(tester, submitPassword);
    await tester.enterText(password, 'fixture-password');
    await tester.tap(submitPassword);
  }

  testWidgets(
    'password recovery guidance opens and closes without changing the session',
    (tester) async {
      final harness = TestHarness();
      final backend = harness.backend;
      backend.on('GET', _status, (_) => _none);
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const DeleteAccountScreen());
      await tester.pumpAndSettle();
      final requestsBeforeHelp = backend.requests.length;
      final help = find.widgetWithText(
        TextButton,
        l10n.deleteAccountScreenRecoveryHelp,
      );
      final instructions = find.text(
        l10n.deleteAccountScreenRecoveryInstructions,
      );

      expect(instructions, findsNothing);
      await tester.ensureVisible(help);
      await tester.tap(help);
      await tester.pumpAndSettle();

      expect(find.byType(AlertDialog), findsOneWidget);
      expect(instructions, findsOneWidget);
      expect(find.byType(TextField), findsNothing);
      expect(harness.services.session.isValidated, isTrue);
      expect(backend.requests, hasLength(requestsBeforeHelp));

      await tester.tap(find.widgetWithText(TextButton, l10n.actionClose));
      await tester.pumpAndSettle();

      expect(instructions, findsNothing);
      expect(help, findsOneWidget);
      expect(harness.services.session.isValidated, isTrue);
      expect(backend.requests, hasLength(requestsBeforeHelp));
    },
  );

  testWidgets(
    'real-shaped receipt retires immediately when a mounted session changes',
    (tester) async {
      final harness = TestHarness();
      final backend = harness.backend;
      var revoked = false;
      backend.on('GET', _status, (_) {
        if (!revoked) return _none;
        return FakeBackend.json({
          'error': {'code': 'SESSION_REVOKED', 'requestId': 'fixture_0123'},
        }, 401);
      });
      backend.on('POST', _schedule, (request) {
        expect(request.headers['authorization'], 'Bearer access');
        expect(revoked, isFalse);
        revoked =
            true; // Native scheduling revokes the initiating session before returning 202.
        return FakeBackend.json(_receipt, 202);
      });
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const DeleteAccountScreen());
      await tester.pumpAndSettle();
      await submit(tester);
      await pumpUntilVisible(
        tester,
        find.text(l10n.deleteAccountScreenScheduled),
      );

      expect(revoked, isTrue);
      expect(find.text(l10n.deleteAccountScreenScheduled), findsOneWidget);
      expect(backend.calls('POST', _schedule), hasLength(1));
      expect(backend.calls('GET', _history), isEmpty);
      expect(backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
      expect(backend.calls('GET', _status), hasLength(1));

      // Keep the actual widget mounted. A different signed-in account must not inherit the receipt.
      backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'u-second'},
      );
      await harness.services.session.adoptSession(
        const TokenPair(
          accessToken: 'other-account',
          refreshToken: 'other-refresh',
        ),
      );
      await tester.pumpAndSettle();

      expect(find.byType(DeleteAccountScreen), findsOneWidget);
      expect(find.text(l10n.deleteAccountScreenScheduled), findsNothing);
      expect(find.text(l10n.deleteAccountScreenSessionChanged), findsOneWidget);
      expect(find.text(l10n.settingsDelete), findsNothing);
      expect(find.text(l10n.deleteAccountScreenRecoveryHelp), findsNothing);
      expect(backend.calls('POST', _schedule), hasLength(1));
    },
  );

  testWidgets(
    'uncertain scheduling never reloads history or exposes a second mutation',
    (tester) async {
      final harness = TestHarness();
      final backend = harness.backend;
      backend.on('GET', _status, (_) => _none);
      backend.on(
        'POST',
        _schedule,
        (_) => FakeBackend.json({
          'error': {'code': 'CONFLICT', 'requestId': 'fixture_0123'},
        }, 409),
      );
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const DeleteAccountScreen());
      await tester.pumpAndSettle();
      await submit(tester);
      await pumpUntilVisible(
        tester,
        find.text(l10n.deleteAccountScreenSubmissionUnconfirmed),
      );
      expect(
        find.text(l10n.deleteAccountScreenSubmissionUnconfirmed),
        findsOneWidget,
      );
      expect(find.text(l10n.deleteAccountScreenScheduled), findsNothing);
      expect(find.text(l10n.settingsDelete), findsNothing);
      expect(find.text(l10n.deleteAccountScreenRecoveryHelp), findsNothing);
      expect(find.text(l10n.deleteAccountScreenCancelDeletion), findsNothing);
      expect(backend.calls('POST', _schedule), hasLength(1));
      expect(backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
      expect(backend.calls('GET', _history), isEmpty);
      expect(backend.calls('GET', _status), hasLength(1));
    },
  );
  testWidgets(
    'unknown dedicated own status hides both actions and can explicitly retry',
    (t) async {
      final h = TestHarness();
      var reads = 0;
      h.backend.on(
        'GET',
        _status,
        (_) => ++reads == 1 ? FakeBackend.json({}, 503) : _none,
      );
      await h.boot();
      final l = await english();
      await pumpScreen(t, h, const DeleteAccountScreen());
      await t.pumpAndSettle();
      expect(find.text(l.deleteAccountScreenStatusUnavailable), findsOneWidget);
      expect(find.text(l.settingsDelete), findsNothing);
      expect(find.text(l.settingsDeactivate), findsNothing);
      expect(h.backend.calls('GET', _history), isEmpty);
      await t.tap(find.text(l.actionRetry));
      await t.pumpAndSettle();
      expect(find.text(l.settingsDelete), findsOneWidget);
      expect(h.backend.calls('GET', _status), hasLength(2));
    },
  );

  testWidgets(
    'current OPEN not cancellable does not expose another deletion or cancellation',
    (t) async {
      final h = TestHarness();
      h.backend.on(
        'GET',
        _status,
        (_) => {
          'state': 'OPEN',
          'request': {
            'requestId': _id,
            'phase': 'IN_PROGRESS',
            'effectiveAt': _at,
            'cancellable': false,
          },
        },
      );
      await h.boot();
      final l = await english();
      await pumpScreen(t, h, const DeleteAccountScreen());
      await t.pumpAndSettle();
      expect(find.text(l.deleteAccountScreenCancelUnavailable), findsOneWidget);
      expect(find.text(l.deleteAccountScreenCancelDeletion), findsNothing);
      expect(find.text(l.settingsDelete), findsNothing);
      expect(h.backend.calls('DELETE', _schedule), isEmpty);
    },
  );

  testWidgets(
    'exact current cancellation reads selected state then consumes only empty204',
    (t) async {
      final h = TestHarness();
      var reads = 0;
      h.backend
        ..on('GET', _status, (_) => ++reads < 3 ? _open : _none)
        ..on('DELETE', _schedule, (_) => http.Response('', 204));
      await h.boot();
      final l = await english();
      await pumpScreen(t, h, const DeleteAccountScreen());
      await t.pumpAndSettle();
      await t.tap(find.text(l.deleteAccountScreenCancelDeletion));
      await t.pumpAndSettle();
      expect(h.backend.calls('DELETE', _schedule), hasLength(1));
      expect(h.backend.calls('GET', _status), hasLength(3));
      expect(find.text(l.settingsDelete), findsOneWidget);
    },
  );
  testWidgets(
    'changed cancellation preflight and uncertain receipt never auto repeat',
    (t) async {
      for (final changed in [true, false]) {
        final h = TestHarness();
        var reads = 0;
        h.backend
          ..on(
            'GET',
            _status,
            (_) => ++reads == 2 && changed
                ? {
                    'state': 'OPEN',
                    'request': {
                      ...(_open['request'] as Map),
                      'requestId': '22222222-2222-4222-8222-222222222222',
                    },
                  }
                : _open,
          )
          ..on('DELETE', _schedule, (_) => http.Response('{}', 204));
        await h.boot();
        final l = await english();
        await pumpScreen(t, h, const DeleteAccountScreen());
        await t.pumpAndSettle();
        await t.tap(find.text(l.deleteAccountScreenCancelDeletion));
        await t.pumpAndSettle();
        expect(
          find.text(l.deleteAccountScreenCancelUnconfirmed),
          findsOneWidget,
        );
        expect(find.text(l.settingsDelete), findsNothing);
        expect(
          h.backend.calls('DELETE', _schedule),
          hasLength(changed ? 0 : 1),
        );
        expect(h.backend.calls('GET', _status), hasLength(2));
        await t.pumpWidget(const SizedBox.shrink());
        await t.pumpAndSettle();
      }
    },
  );
  testWidgets(
    'old password modal retires on replacement owner without schedule',
    (t) async {
      final h = TestHarness();
      h.backend.on('GET', _status, (_) => _none);
      await h.boot();
      final l = await english();
      await pumpScreen(t, h, const DeleteAccountScreen());
      await t.pumpAndSettle();
      await t.ensureVisible(find.text(l.settingsDelete));
      await t.tap(find.text(l.settingsDelete));
      final confirm = find.widgetWithText(
        TextButton,
        l.deleteAccountScreenContinue,
      );
      await pumpUntilVisible(t, confirm);
      await t.tap(confirm);
      await pumpUntilVisible(t, find.byType(TextField));
      await t.enterText(find.byType(TextField), 'synthetic-private-password');
      h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'replacement'},
      );
      await h.services.session.adoptSession(
        const TokenPair(accessToken: 'other', refreshToken: 'other-refresh'),
      );
      await t.pumpAndSettle();
      expect(find.byType(AlertDialog), findsNothing);
      expect(find.text(l.deleteAccountScreenSessionChanged), findsOneWidget);
      expect(h.backend.calls('POST', _schedule), isEmpty);
    },
  );
}
