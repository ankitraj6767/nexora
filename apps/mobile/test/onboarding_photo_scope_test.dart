import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:image_picker/image_picker.dart';
import 'package:nexora_mobile/src/features/onboarding/onboarding_screen.dart';

import 'durable_onboarding_test.dart' as durable;
import 'edit_profile_owner_scope_test.dart' as owner;
import 'edit_profile_photo_scope_test.dart' as photo;
import 'support/harness.dart';
import 'support/own_profile_fixture.dart';

const start = '/api/v1/users/me/onboarding/start';
const step = '/api/v1/users/me/onboarding/steps/6';
const chooseKey = Key('onboarding-photo-choose'),
    checkKey = Key('onboarding-photo-check'),
    skipKey = Key('onboarding-skip-step');

Future<owner.Fixture> fixture([Map<String, Object?> fields = const {}]) async {
  final f = await owner.fixture(fields);
  f.h.backend
    ..on('POST', start, (_) => durable.receipt(completed: [1, 5]))
    ..on('POST', step, (r) {
      final skipped = jsonDecode(r.body)['skipped'] as bool;
      return durable.receipt(
        completed: [1, 5, if (!skipped) 6],
        skipped: [if (skipped) 6],
      );
    });
  return f;
}

Future<void> open(
  WidgetTester t,
  owner.Fixture f, {
  Future<XFile?> Function()? picker,
}) async {
  await pumpScreen(
    t,
    f.h,
    OnboardingScreen(photoPicker: picker ?? (() async => photo.photo())),
  );
  await t.pumpAndSettle();
}

Future<void> choose(WidgetTester t) async {
  final button = find.byKey(chooseKey);
  await t.ensureVisible(button);
  await t.tap(button);
  await t.pump();
}

void main() {
  testWidgets(
    'actual READY own avatar receipt before genuine explicit Next/step6 completed',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      photo.pipeline(f);
      f.h.backend.on('GET', photo.assetPath, (_) => held.future);
      final l = await english();
      await open(t, f);
      expect(find.text(l.onboardingPhotoTitle), findsOneWidget);
      await choose(t);
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('GET', photo.assetPath), hasLength(1));
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
      expect(f.h.backend.calls('POST', step), isEmpty);
      expect(find.text(l.onboardingPhotoSet), findsNothing);
      held.complete(photo.asset());
      await t.pumpAndSettle();
      expect(jsonDecode(f.h.backend.calls('PATCH', owner.patch).single.body), {
        'avatarMediaId': photo.id,
      });
      expect(f.h.services.session.me?.avatarMediaId, photo.id);
      expect(find.text(l.onboardingPhotoSet), findsOneWidget);
      expect(f.h.backend.calls('POST', step), isEmpty);
      await t.tap(find.widgetWithText(FilledButton, l.actionNext));
      await t.pumpAndSettle();
      expect(jsonDecode(f.h.backend.calls('POST', step).single.body), {
        'skipped': false,
      });
    },
  );

  testWidgets(
    'processing not complete; explicit same asset current check attaches only READY, no step automatically',
    (t) async {
      final f = await fixture();
      photo.pipeline(f, completion: photo.asset(status: 'PROCESSING'));
      f.h.backend.on('GET', photo.assetPath, (_) => http.Response('{}', 503));
      final l = await english();
      await open(t, f);
      await choose(t);
      await t.pump(const Duration(milliseconds: 600));
      await t.pumpAndSettle();
      expect(find.text(l.editProfilePhotoProcessing), findsOneWidget);
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
      expect(f.h.backend.calls('POST', step), isEmpty);
      f.h.backend.on('GET', photo.assetPath, (_) => photo.asset());
      final check = find.byKey(checkKey);
      await t.ensureVisible(check);
      await t.tap(check);
      await t.pumpAndSettle();
      expect(f.h.backend.calls('POST', photo.tickets), hasLength(1));
      expect(f.h.backend.calls('PATCH', owner.patch), hasLength(1));
      expect(find.text(l.onboardingPhotoSet), findsOneWidget);
      expect(f.h.backend.calls('POST', step), isEmpty);
    },
  );

  testWidgets(
    'appbar Skip before dispatch retires prior selected upload; durable step truly skipped',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      photo.pipeline(f);
      f.h.backend.on('GET', photo.assetPath, (_) => held.future);
      await open(t, f);
      await choose(t);
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('GET', photo.assetPath), hasLength(1));
      await t.tap(find.byKey(skipKey));
      await t.pumpAndSettle();
      held.complete(photo.asset());
      await t.pumpAndSettle();
      expect(jsonDecode(f.h.backend.calls('POST', step).single.body), {
        'skipped': true,
      });
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
    },
  );

  testWidgets(
    'Skip blocked while native attachment already attempted; no false cancelled or completed step',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      photo.pipeline(f);
      final base = f.current;
      f.h.backend.on('PATCH', owner.patch, (_) => held.future);
      final l = await english();
      await open(t, f);
      await choose(t);
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('PATCH', owner.patch), hasLength(1));
      expect(t.widget<TextButton>(find.byKey(skipKey)).onPressed, isNull);
      expect(f.h.backend.calls('POST', step), isEmpty);
      held.complete(applyOwnPatch(base, {'avatarMediaId': photo.id}));
      await t.pumpAndSettle();
      expect(find.text(l.onboardingPhotoSet), findsOneWidget);
      expect(t.widget<TextButton>(find.byKey(skipKey)).onPressed, isNotNull);
    },
  );

  testWidgets(
    'old gallery result after replacement owner never starts current upload/step',
    (t) async {
      final f = await fixture(), held = Completer<XFile?>();
      photo.pipeline(f);
      final l = await english();
      await open(t, f, picker: () => held.future);
      await choose(t);
      await owner.replace(f);
      held.complete(photo.photo());
      await t.pumpAndSettle();
      expect(find.text(l.editProfileScopeUnavailable), findsOneWidget);
      expect(f.h.backend.calls('POST', photo.tickets), isEmpty);
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
      expect(f.h.backend.calls('POST', step), isEmpty);
    },
  );

  testWidgets(
    'old READY read after owner change cannot attach using replacement session',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      photo.pipeline(f);
      f.h.backend.on('GET', photo.assetPath, (_) => held.future);
      await open(t, f);
      await choose(t);
      await t.pump(const Duration(milliseconds: 50));
      await owner.replace(f);
      held.complete(photo.asset());
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
      expect(f.h.backend.calls('POST', step), isEmpty);
    },
  );

  testWidgets(
    'old exact avatar receipt cannot mark replacement onboarding photo or progress',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      photo.pipeline(f);
      final base = f.current, l = await english();
      f.h.backend.on('PATCH', owner.patch, (_) => held.future);
      await open(t, f);
      await choose(t);
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('PATCH', owner.patch), hasLength(1));
      await owner.replace(f);
      held.complete(applyOwnPatch(base, {'avatarMediaId': photo.id}));
      await t.pumpAndSettle();
      expect(find.text(l.onboardingPhotoSet), findsNothing);
      expect(f.h.services.session.me?.avatarMediaId, isNull);
      expect(f.h.backend.calls('POST', step), isEmpty);
    },
  );

  testWidgets(
    'already current exact own READY avatar permits genuine Next without re-upload or attachment',
    (t) async {
      final f = await fixture({'avatarMediaId': photo.id});
      photo.pipeline(f);
      final l = await english();
      await open(t, f);
      expect(find.text(l.onboardingPhotoSet), findsOneWidget);
      expect(f.h.backend.calls('GET', photo.assetPath), hasLength(1));
      expect(f.h.backend.calls('POST', photo.tickets), isEmpty);
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
      await t.tap(find.widgetWithText(FilledButton, l.actionNext));
      await t.pumpAndSettle();
      expect(jsonDecode(f.h.backend.calls('POST', step).single.body), {
        'skipped': false,
      });
    },
  );

  testWidgets(
    'ambiguous native attachment review current read only, no automatic duplicate or completion',
    (t) async {
      final f = await fixture();
      photo.pipeline(f);
      f.h.backend.on('PATCH', owner.patch, (_) => http.Response('{}', 503));
      final l = await english();
      await open(t, f);
      await choose(t);
      await t.pumpAndSettle();
      expect(find.text(l.editProfileReviewUnknown), findsOneWidget);
      expect(find.text(l.onboardingPhotoSet), findsNothing);
      await t.tap(find.text(l.editProfileReviewCurrent));
      await t.pumpAndSettle();
      expect(f.h.backend.calls('POST', photo.tickets), hasLength(1));
      expect(f.h.backend.calls('PATCH', owner.patch), hasLength(1));
      expect(f.h.backend.calls('POST', step), isEmpty);
    },
  );

  testWidgets(
    'same owner credential refresh retires earlier selected photo read; no stale attachment or progress',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      photo.pipeline(f);
      f.h.backend.on('GET', photo.assetPath, (_) => held.future);
      final l = await english();
      await open(t, f);
      await choose(t);
      await t.pump(const Duration(milliseconds: 50));
      const count = '/api/v1/notifications/unread-count';
      var reads = 0;
      f.h.backend
        ..on(
          'GET',
          count,
          (_) => ++reads == 1
              ? FakeBackend.json({
                  'error': {'code': 'UNAUTHORIZED'},
                }, 401)
              : {'count': 2},
        )
        ..on(
          'POST',
          '/api/v1/auth/refresh',
          (_) => {
            'accessToken': 'new-same-owner',
            'refreshToken': 'new-refresh',
          },
        );
      await f.h.services.api.get(count);
      held.complete(photo.asset());
      await t.pumpAndSettle();
      expect(find.text(l.onboardingPhotoSet), findsNothing);
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
      expect(f.h.backend.calls('POST', step), isEmpty);
    },
  );
  testWidgets(
    'selected own photo slot changed before attach; exact current review and no step advance',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      photo.pipeline(f);
      f.h.backend.on('GET', photo.assetPath, (_) => held.future);
      final l = await english();
      await open(t, f);
      await choose(t);
      await t.pump(const Duration(milliseconds: 50));
      f.current = ownProfile({'avatarMediaId': photo.replacement});
      held.complete(photo.asset());
      await t.pumpAndSettle();
      expect(find.text(l.editProfileReviewChanged), findsOneWidget);
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
      expect(f.h.backend.calls('POST', step), isEmpty);
      expect(find.text(l.onboardingPhotoSet), findsNothing);
    },
  );

  testWidgets(
    'failed or rejected processing never marks photo or onboarding step complete',
    (t) async {
      final f = await fixture();
      photo.pipeline(f, completion: photo.asset(status: 'REJECTED'));
      final l = await english();
      await open(t, f);
      await choose(t);
      await t.pumpAndSettle();
      expect(find.text(l.composerUploadFailed), findsOneWidget);
      expect(find.text(l.onboardingPhotoSet), findsNothing);
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
      expect(f.h.backend.calls('POST', step), isEmpty);
      expect(t.widget<TextButton>(find.byKey(skipKey)).onPressed, isNotNull);
    },
  );
}
