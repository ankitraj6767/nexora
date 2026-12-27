import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:image_picker/image_picker.dart';
import 'package:nexora_mobile/src/features/profile/edit_profile_screen.dart';
import 'package:nexora_mobile/src/models/media.dart';
import 'package:nexora_mobile/src/services/media_service.dart';

import 'edit_profile_owner_scope_test.dart' as owner;
import 'support/harness.dart';
import 'support/own_profile_fixture.dart';

const id = '00000000-0000-4000-8000-000000000f02';
const replacement = '00000000-0000-4000-8000-000000000f03';
const tickets = '/api/v1/media/tickets',
    object = '/profile-object',
    assetPath = '/api/v1/media/$id',
    complete = '$assetPath/complete';
const signed = 'https://media.example.invalid/synthetic-profile-only';
final png = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNwSVsFAAJGAVXqTVbLAAAAAElFTkSuQmCC',
);
XFile photo() =>
    XFile.fromData(png, name: 'fixture.png', mimeType: 'image/png');
Map<String, Object?> asset({
  String status = 'READY',
  String kind = 'IMAGE',
  String target = id,
  String url = signed,
  DateTime? expiry,
}) => {
  'id': target,
  'kind': kind,
  'status': status,
  'contentType': 'image/png',
  'renditions': status == 'READY'
      ? [
          {
            'variant': 'ORIGINAL',
            'url': url,
            'contentType': 'image/png',
            'width': 1,
            'height': 1,
            'byteSize': png.length,
            'expiresAt':
                (expiry ??
                        DateTime.now().toUtc().add(const Duration(minutes: 5)))
                    .toIso8601String(),
          },
        ]
      : <Object>[],
};
void pipeline(owner.Fixture f, {Object? completion}) {
  f.h.backend
    ..on('POST', tickets, (r) {
      expect(jsonDecode(r.body), {
        'byteSize': png.length,
        'contentType': 'image/png',
      });
      return FakeBackend.json({
        'assetId': id,
        'url': 'https://storage.test$object',
        'method': 'PUT',
        'headers': {},
      }, 201);
    })
    ..on('PUT', object, (r) {
      expect(
        r.headers.keys.any((key) => key.toLowerCase() == 'authorization'),
        isFalse,
      );
      expect(r.bodyBytes, png);
      return http.Response('', 200);
    })
    ..on('POST', complete, (_) => completion ?? asset())
    ..on('GET', assetPath, (_) => asset());
}

Future<void> open(
  WidgetTester t,
  owner.Fixture f, {
  Future<XFile?> Function(bool)? picker,
}) async {
  await pumpScreen(
    t,
    f.h,
    EditProfileScreen(photoPicker: picker ?? ((_) async => photo())),
  );
  await t.pumpAndSettle();
}

Future<void> select(WidgetTester t, String label) async {
  final finder = find.text(label);
  await owner.reveal(t, finder);
  await t.tap(finder);
  await t.pump();
}

void main() {
  test(
    'current owned exact image read: READY requires selected IMAGE and safe unexpired signed picture',
    () async {
      final f = await owner.fixture();
      pipeline(f);
      final service = f.h.services.media;
      expect((await service.readOwnProfileImageExact(id)).isReady, isTrue);
      for (final invalid in [
        asset(target: replacement),
        asset(kind: 'GIF'),
        asset(url: 'javascript:alert(1)'),
        asset(
          expiry: DateTime.now().toUtc().subtract(const Duration(seconds: 1)),
        ),
        {...asset(), 'renditions': <Object>[]},
      ]) {
        f.h.backend.on('GET', assetPath, (_) => invalid);
        await expectLater(
          service.readOwnProfileImageExact(id),
          throwsFormatException,
        );
      }
      f.h.backend.on('GET', assetPath, (_) => asset(status: 'PROCESSING'));
      expect((await service.readOwnProfileImageExact(id)).isReady, isFalse);
      expect(
        MediaService.profileImageRendition(
          MediaAsset.fromJson(asset()),
          targetWidth: 72,
        ),
        isNotNull,
      );
      expect(
        MediaService.profileImageRendition(
          MediaAsset.fromJson(asset(kind: 'GIF')),
          targetWidth: 72,
        ),
        isNull,
      );
    },
  );

  testWidgets(
    'upload ready phase alone never attaches before fresh own exact READY proof; exact avatar PATCH once',
    (t) async {
      final f = await owner.fixture(), held = Completer<Object?>();
      pipeline(f);
      f.h.backend.on('GET', assetPath, (_) => held.future);
      final l = await english();
      await open(t, f);
      await select(t, l.editProfileChangePhoto);
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('GET', assetPath), hasLength(1));
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
      held.complete(asset());
      await t.pumpAndSettle();
      expect(jsonDecode(f.h.backend.calls('PATCH', owner.patch).single.body), {
        'avatarMediaId': id,
      });
      expect(f.h.services.session.me?.avatarMediaId, id);
      expect(find.text(l.editProfilePhotoUpdated), findsOneWidget);
    },
  );

  testWidgets(
    'still processing never attaches; explicit same asset read-only check before READY cover PATCH, no new upload',
    (t) async {
      final f = await owner.fixture();
      pipeline(f, completion: asset(status: 'PROCESSING'));
      f.h.backend.on('GET', assetPath, (_) => http.Response('{}', 503));
      final l = await english();
      await open(t, f);
      await select(t, l.editProfileChangeCover);
      await t.pump(const Duration(milliseconds: 600));
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
      expect(find.text(l.editProfilePhotoProcessing), findsOneWidget);
      final check = find.byKey(const ValueKey('profile-photo-check-cover'));
      expect(check, findsOneWidget);
      f.h.backend.on('GET', assetPath, (_) => asset());
      await t.ensureVisible(check);
      await t.tap(check);
      await t.pumpAndSettle();
      expect(f.h.backend.calls('POST', tickets), hasLength(1));
      expect(jsonDecode(f.h.backend.calls('PATCH', owner.patch).single.body), {
        'coverMediaId': id,
      });
      expect(find.text(l.editProfileCoverUpdated), findsOneWidget);
    },
  );

  testWidgets('failed image processing no attachment or invented readiness', (
    t,
  ) async {
    final f = await owner.fixture();
    pipeline(f, completion: asset(status: 'REJECTED'));
    final l = await english();
    await open(t, f);
    await select(t, l.editProfileChangePhoto);
    await t.pumpAndSettle();
    expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
    expect(find.text(l.composerUploadFailed), findsOneWidget);
    expect(
      find.byKey(const ValueKey('profile-photo-check-avatar')),
      findsNothing,
    );
  });

  testWidgets(
    'old gallery file result cannot begin upload for replacement account',
    (t) async {
      final f = await owner.fixture(), held = Completer<XFile?>();
      pipeline(f);
      final l = await english();
      await open(t, f, picker: (_) => held.future);
      await select(t, l.editProfileChangePhoto);
      await owner.replace(f);
      held.complete(photo());
      await t.pumpAndSettle();
      expect(find.text(l.editProfileScopeUnavailable), findsOneWidget);
      expect(f.h.backend.calls('POST', tickets), isEmpty);
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
    },
  );

  testWidgets(
    'old own READY read result cannot attach old asset under replacement credentials',
    (t) async {
      final f = await owner.fixture(), held = Completer<Object?>();
      pipeline(f);
      f.h.backend.on('GET', assetPath, (_) => held.future);
      final l = await english();
      await open(t, f);
      await select(t, l.editProfileChangePhoto);
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('GET', assetPath), hasLength(1));
      await owner.replace(f);
      held.complete(asset());
      await t.pumpAndSettle();
      expect(find.text(l.editProfileScopeUnavailable), findsOneWidget);
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
      expect(find.text(l.editProfilePhotoUpdated), findsNothing);
    },
  );

  testWidgets(
    'selected slot changed on another device; fresh current owner check refuses replacement write',
    (t) async {
      final f = await owner.fixture({'avatarMediaId': owner.imageId}),
          held = Completer<Object?>();
      pipeline(f);
      f.h.backend.on('GET', assetPath, (_) => held.future);
      final l = await english();
      await open(t, f);
      await select(t, l.editProfileChangePhoto);
      await t.pump(const Duration(milliseconds: 50));
      f.current = ownProfile({'avatarMediaId': replacement});
      held.complete(asset());
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
      expect(find.text(l.editProfileReviewChanged), findsOneWidget);
      expect(f.h.services.session.me?.avatarMediaId, replacement);
    },
  );

  testWidgets(
    'attempted photo attach unknown, explicit current review does not repeat upload or write',
    (t) async {
      final f = await owner.fixture();
      pipeline(f);
      f.h.backend.on('PATCH', owner.patch, (_) => http.Response('{}', 503));
      final l = await english();
      await open(t, f);
      await select(t, l.editProfileChangePhoto);
      await t.pumpAndSettle();
      expect(find.text(l.editProfileReviewUnknown), findsOneWidget);
      expect(find.text(l.editProfilePhotoUpdated), findsNothing);
      await t.tap(find.text(l.editProfileReviewCurrent));
      await t.pumpAndSettle();
      expect(f.h.backend.calls('POST', tickets), hasLength(1));
      expect(f.h.backend.calls('PATCH', owner.patch), hasLength(1));
    },
  );

  testWidgets(
    'current selected removal preflight changed slot never clears newer photo',
    (t) async {
      final f = await owner.fixture({'avatarMediaId': owner.imageId});
      final l = await english();
      await open(t, f);
      await select(t, l.editProfileRemovePhoto);
      await t.pumpAndSettle();
      f.current = ownProfile({'avatarMediaId': replacement});
      await t.tap(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.text(l.actionRemove),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text(l.editProfileReviewChanged), findsOneWidget);
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
      expect(f.h.services.session.me?.avatarMediaId, replacement);
    },
  );

  testWidgets(
    'exact selected clear receipt only removes avatar, preserves cover',
    (t) async {
      final f = await owner.fixture({
        'avatarMediaId': owner.imageId,
        'coverMediaId': replacement,
      });
      final l = await english();
      await open(t, f);
      await select(t, l.editProfileRemovePhoto);
      await t.pumpAndSettle();
      await t.tap(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.text(l.actionRemove),
        ),
      );
      await t.pumpAndSettle();
      expect(jsonDecode(f.h.backend.calls('PATCH', owner.patch).single.body), {
        'clearAvatar': true,
      });
      expect(f.h.services.session.me?.avatarMediaId, isNull);
      expect(f.h.services.session.me?.coverMediaId, replacement);
      expect(find.text(l.editProfileImageRemoved), findsOneWidget);
    },
  );

  test(
    'held earlier generic same-owner profile refresh cannot overwrite later exact own receipt',
    () async {
      final f = await owner.fixture({'bio': 'Earlier bio'}),
          started = Completer<void>(),
          held = Completer<Object?>();
      final session = f.h.services.session, api = f.h.services.api;
      final before = f.current;
      f.h.backend.on('GET', owner.me, (_) {
        started.complete();
        return held.future;
      });
      final pending = session.refreshProfile();
      await started.future;
      final receipt = await f.h.services.profiles.updateOwnExact('u-me', {
        'bio': 'New verified bio',
      });
      expect(
        session.adoptOwnProfileReceipt(
          receipt,
          owner: 'u-me',
          generation: api.sessionGeneration,
          epoch: api.credentialEpoch,
        ),
        isTrue,
      );
      held.complete(before);
      await pending;
      expect(session.me?.bio, 'New verified bio');
    },
  );
  testWidgets(
    'explicit cancel during own READY preflight prevents later attachment, no asset delete or replay',
    (t) async {
      final f = await owner.fixture(), held = Completer<Object?>();
      pipeline(f);
      f.h.backend.on('GET', assetPath, (_) => held.future);
      final l = await english();
      await open(t, f);
      await select(t, l.editProfileChangePhoto);
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('GET', assetPath), hasLength(1));
      final cancel = find.byTooltip(l.mediaCancelUpload);
      await t.ensureVisible(cancel);
      await t.tap(cancel);
      await t.pump();
      held.complete(asset());
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
      expect(f.h.backend.calls('DELETE', assetPath), isEmpty);
      expect(f.h.backend.calls('POST', tickets), hasLength(1));
      expect(find.text(l.editProfilePhotoUpdated), findsNothing);
    },
  );

  testWidgets(
    'late exact old owner attachment receipt cannot paint or announce on replacement profile',
    (t) async {
      final f = await owner.fixture(), held = Completer<Object?>();
      pipeline(f);
      final old = f.current;
      f.h.backend.on('PATCH', owner.patch, (_) => held.future);
      final l = await english();
      await open(t, f);
      await select(t, l.editProfileChangePhoto);
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('PATCH', owner.patch), hasLength(1));
      await owner.replace(f);
      held.complete(applyOwnPatch(old, {'avatarMediaId': id}));
      await t.pumpAndSettle();
      expect(find.text(l.editProfileScopeUnavailable), findsOneWidget);
      expect(find.text(l.editProfilePhotoUpdated), findsNothing);
      expect(f.h.services.session.me?.avatarMediaId, isNull);
      expect(f.h.backend.calls('PATCH', owner.patch), hasLength(1));
    },
  );
}
