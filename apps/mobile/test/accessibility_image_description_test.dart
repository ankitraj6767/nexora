import 'dart:async';
import 'dart:ui' as ui;

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:mocktail/mocktail.dart';
import 'package:nexora_mobile/src/core/local_store.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/post_detail_screen.dart';
import 'package:nexora_mobile/src/features/media/media_viewer_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/models/media.dart';
import 'package:nexora_mobile/src/services/settings_controller.dart';
import 'package:nexora_mobile/src/widgets/post_media.dart';
import 'package:nexora_mobile/src/util/l10n_format.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/settings/accessibility_screen.dart';

import 'support/harness.dart';
import 'support/fake_storage.dart';

const key = Key('accessibility-image-descriptions');
const storageKey = 'nx_show_image_descriptions';
const postId = '00000000-0000-4000-8000-000000000001';
const feedPath = '/api/v1/feed';
const detailPath = '/api/v1/posts/$postId';

String imageUrl(int n) => 'https://image-description-fixture.invalid/$n.png';

Map<String, Object?> image(
  int n,
  String? alt, {
  String kind = 'IMAGE',
  String status = 'READY',
  bool rendition = true,
}) => {
  'id': '11111111-0000-4000-8000-${n.toString().padLeft(12, '0')}',
  'kind': kind,
  'status': status,
  'altText': alt,
  'width': 100,
  'height': 100,
  'renditions': rendition
      ? [
          {
            'variant': 'ORIGINAL',
            'url': imageUrl(n),
            'width': 100,
            'height': 100,
            'contentType': 'image/png',
          },
        ]
      : [],
};

Map<String, Object?> post(List<Map<String, Object?>> media) => {
  'id': postId,
  'authorId': 'synthetic-author',
  'authorHandle': 'fixtureauthor',
  'authorDisplayName': 'Fixture author',
  'body': 'Synthetic current post',
  'audience': 'PUBLIC',
  'createdAt': '2026-12-12T09:07:06Z',
  'kind': 'POST',
  'state': 'PUBLISHED',
  'isOwn': false,
  'canReply': true,
  'media': media,
};

class Fixture {
  Fixture(List<Map<String, Object?>> media) {
    addTearDown(h.services.dispose);
    h.backend
      ..on(
        'GET',
        feedPath,
        (_) => {
          'kind': 'HOME',
          'items': [post(media)],
          'nextCursor': null,
          'rankingVersion': 3,
          'followedSharePercent': 0,
        },
      )
      ..on('GET', detailPath, (_) => post(media))
      ..on('GET', '$detailPath/comments', (_) => <Object>[]);
  }
  final h = TestHarness();

  Future<void> open(WidgetTester t) async {
    await bootApp(t, h);
    await t.pumpAndSettle();
    expect(find.byType(HomeShell), findsOneWidget);
  }

  Future<void> accessibility(WidgetTester t) async {
    GoRouter.of(
      t.element(find.byType(HomeShell)),
    ).push('/settings/accessibility');
    await t.pumpAndSettle();
    expect(find.byType(AccessibilityScreen), findsOneWidget);
  }

  Future<void> detail(WidgetTester t, {bool settle = true}) async {
    GoRouter.of(t.element(find.byType(HomeShell))).push('/p/$postId');
    await t.pump();
    if (settle) {
      await t.pumpAndSettle();
    } else {
      await t.pump(const Duration(milliseconds: 800));
      await t.pump();
    }
    expect(find.byType(PostDetailScreen), findsOneWidget);
  }
}

Future<void> toggle(WidgetTester t) async {
  final target = find.byKey(key);
  if (target.evaluate().isEmpty) {
    await t.scrollUntilVisible(
      target,
      180,
      scrollable: find
          .descendant(
            of: find.byType(AccessibilityScreen),
            matching: find.byType(Scrollable),
          )
          .first,
    );
  }
  await t.ensureVisible(target);
  await t.pumpAndSettle();
  expect(target.hitTestable(), findsOneWidget);
  await t.tap(target);
  await t.pumpAndSettle();
}

Finder labels(Finder matching) =>
    find.descendant(of: find.byType(PostImageDescriptions), matching: matching);

/// Supply a synthetic pixel to the existing image provider's in-memory cache;
/// the ordinary grid and viewer run unchanged, without actual file/network IO.
void cacheFixtureImages(Iterable<int> ids) {
  for (final n in ids) {
    final provider = CachedNetworkImageProvider(imageUrl(n));
    final recorder = ui.PictureRecorder();
    final canvas = Canvas(recorder);
    canvas.drawRect(
      const Rect.fromLTWH(0, 0, 1, 1),
      Paint()..color = Colors.blue,
    );
    final picture = recorder.endRecording();
    final pixel = picture.toImageSync(1, 1);
    picture.dispose();
    PaintingBinding.instance.imageCache.putIfAbsent(
      provider,
      () => OneFrameImageStreamCompleter(Future.value(ImageInfo(image: pixel))),
    );
    addTearDown(() => PaintingBinding.instance.imageCache.evict(provider));
  }
}

void main() {
  testWidgets(
    'registered accessibility page offers image description preference',
    (t) async {
      final h = TestHarness();
      addTearDown(h.services.dispose);
      await bootApp(t, h);
      GoRouter.of(
        t.element(find.byType(HomeShell)),
      ).push('/settings/accessibility');
      await t.pumpAndSettle();
      expect(find.byType(AccessibilityScreen), findsOneWidget);
      final label = find.text('Always show image descriptions');
      await t.scrollUntilVisible(
        label,
        180,
        scrollable: find
            .descendant(
              of: find.byType(AccessibilityScreen),
              matching: find.byType(Scrollable),
            )
            .first,
      );
      await t.ensureVisible(label);
      await t.pumpAndSettle();
      expect(label.hitTestable(), findsOneWidget);
      final tile = find.ancestor(
        of: label,
        matching: find.byType(SwitchListTile),
      );
      expect(t.widget<SwitchListTile>(tile).value, isFalse);
      await t.tap(label);
      await t.pumpAndSettle();
      expect(t.widget<SwitchListTile>(tile).value, isTrue);
    },
  );
  test(
    'device-only stored exact value defaults off, malformed is not opt-in, survives session clear',
    () async {
      final data = <String, String>{};
      final store = LocalStore(inMemorySecureStorage(data));
      final settings = SettingsController(store);
      addTearDown(settings.dispose);
      await settings.load();
      expect(settings.showImageDescriptions, isFalse);
      data[storageKey] = 'invalid';
      await settings.load();
      expect(await store.readShowImageDescriptions(), isNull);
      expect(settings.showImageDescriptions, isFalse);
      expect(await settings.setShowImageDescriptions(true), isTrue);
      expect(data[storageKey], 'true');
      await store.clearSessionScoped();
      final restored = SettingsController(store);
      addTearDown(restored.dispose);
      await restored.load();
      expect(restored.showImageDescriptions, isTrue);
      expect(await restored.setShowImageDescriptions(false), isTrue);
      expect(await store.readShowImageDescriptions(), isFalse);
    },
  );

  test(
    'failed and pending local writes never apply premature or racing changes',
    () async {
      final data = <String, String>{};
      final storage = inMemorySecureStorage(data);
      final settings = SettingsController(LocalStore(storage));
      addTearDown(settings.dispose);
      await settings.load();
      when(
        () => storage.write(key: storageKey, value: 'true'),
      ).thenThrow(StateError('synthetic storage failure'));
      expect(await settings.setShowImageDescriptions(true), isFalse);
      expect(settings.showImageDescriptions, isFalse);
      expect(settings.savingImageDescriptions, isFalse);
      final held = Completer<void>();
      when(
        () => storage.write(key: storageKey, value: 'true'),
      ).thenAnswer((_) => held.future);
      final pending = settings.setShowImageDescriptions(true);
      expect(settings.showImageDescriptions, isFalse);
      expect(settings.savingImageDescriptions, isTrue);
      expect(await settings.setShowImageDescriptions(false), isFalse);
      held.complete();
      expect(await pending, isTrue);
      expect(settings.showImageDescriptions, isTrue);
      expect(settings.savingImageDescriptions, isFalse);
    },
  );

  testWidgets(
    'actual feed toggle preserves existing tile semantics/viewer and only renders current visible image descriptions',
    (t) async {
      final semantics = t.ensureSemantics();
      try {
        cacheFixtureImages([1, 2, 3, 4]);
        final f = Fixture([
          image(1, 'Synthetic first description'),
          image(2, 'Synthetic second description'),
          image(3, 'Synthetic displayed third description'),
          image(4, 'Synthetic hidden fourth description'),
        ]);
        await f.open(t);
        expect(find.byType(PostMediaGrid), findsOneWidget);
        expect(labels(find.text('Synthetic first description')), findsNothing);
        final original = find.byWidgetPredicate(
          (w) =>
              w is Semantics &&
              w.properties.label == 'Synthetic first description',
        );
        expect(original, findsOneWidget);
        final originalGrid = t.element(find.byType(PostMediaGrid));
        await f.accessibility(t);
        final requests = f.h.backend.requests.length;
        await toggle(t);
        expect(f.h.storage[storageKey], 'true');
        expect(f.h.backend.requests, hasLength(requests));
        GoRouter.of(t.element(find.byType(AccessibilityScreen))).pop();
        await t.pumpAndSettle();
        expect(t.element(find.byType(PostMediaGrid)), same(originalGrid));
        expect(original, findsOneWidget);
        expect(
          find.bySemanticsLabel('Synthetic first description'),
          findsOneWidget,
        );
        expect(
          labels(find.text('Synthetic first description')),
          findsOneWidget,
        );
        expect(
          labels(find.text('Synthetic second description')),
          findsOneWidget,
        );
        expect(
          labels(find.text('Synthetic displayed third description')),
          findsOneWidget,
        );
        expect(
          labels(find.text('Synthetic hidden fourth description')),
          findsNothing,
        );
        expect(labels(find.text('Image 1 description')), findsOneWidget);
        expect(labels(find.text('Image 3 description')), findsOneWidget);
        expect(labels(find.byType(ExcludeSemantics)), findsOneWidget);

        await t.ensureVisible(original);
        await t.tap(original);
        await t.pumpAndSettle();
        expect(find.byType(MediaViewerScreen), findsOneWidget);
        expect(
          find.descendant(
            of: find.byType(MediaViewerScreen),
            matching: find.text('Synthetic first description'),
          ),
          findsOneWidget,
        );
        GoRouter.of(t.element(find.byType(MediaViewerScreen))).pop();
        await t.pumpAndSettle();
        await f.accessibility(t);
        final offRequests = f.h.backend.requests.length;
        await toggle(t);
        expect(f.h.storage[storageKey], 'false');
        expect(f.h.backend.requests, hasLength(offRequests));
        GoRouter.of(t.element(find.byType(AccessibilityScreen))).pop();
        await t.pumpAndSettle();
        expect(labels(find.text('Synthetic first description')), findsNothing);
        expect(original, findsOneWidget);
        expect(t.element(find.byType(PostMediaGrid)), same(originalGrid));
      } finally {
        semantics.dispose();
      }
    },
  );

  for (final entry in <(String, List<Map<String, Object?>>)>[
    ('missing and blank', [image(1, null), image(2, '   ')]),
    (
      'unsupported kind and pending',
      [
        image(1, 'Synthetic video description', kind: 'VIDEO'),
        image(
          2,
          'Synthetic pending description',
          status: 'PROCESSING',
          rendition: false,
        ),
      ],
    ),
    (
      'failed and no rendition',
      [
        image(
          1,
          'Synthetic failed description',
          status: 'FAILED',
          rendition: false,
        ),
        image(2, 'Synthetic placeholder description', rendition: false),
      ],
    ),
  ]) {
    testWidgets(
      'registered detail never adds visual descriptions for ${entry.$1}',
      (t) async {
        cacheFixtureImages([1, 2]);
        final f = Fixture([]);
        f.h.backend.on('GET', detailPath, (_) => post(entry.$2));
        await f.h.services.store.writeShowImageDescriptions(true);
        await f.open(t);
        await f.detail(t, settle: false);
        expect(find.byType(PostImageDescriptions), findsOneWidget);
        expect(labels(find.byType(Text)), findsNothing);
        expect(f.h.backend.calls('GET', detailPath), hasLength(1));
        expect(f.h.backend.calls('GET', '/api/v1/media/*'), isEmpty);
        expect(t.takeException(), isNull);
      },
    );
  }

  testWidgets(
    'restored preference shows only supplied full visible text at 320x480 Arabic RTL and larger text',
    (t) async {
      t.view.physicalSize = const Size(320, 480);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      cacheFixtureImages([1]);
      const long =
          'وصف تجريبي للصورة يظهر بالكامل مع تكبير النص. هذا وصف طويل للتأكد من أن النص يلتف إلى عدة أسطر ولا يختفي.';
      final f = Fixture([]);
      f.h.backend.on('GET', detailPath, (_) => post([image(1, long)]));
      await f.h.services.store.writeLocale('ar');
      await f.h.services.store.writeTextScale(1.4);
      await f.h.services.store.writeShowImageDescriptions(true);
      await f.open(t);
      await f.detail(t);
      final context = t.element(find.byType(PostDetailScreen));
      expect(Directionality.of(context), TextDirection.rtl);
      final w = L10n.of(context);
      final text = labels(find.text(long));
      if (text.evaluate().isEmpty) {
        await t.scrollUntilVisible(
          text,
          160,
          scrollable: find
              .descendant(
                of: find.byType(PostDetailScreen),
                matching: find.byType(Scrollable),
              )
              .first,
        );
      }
      await t.ensureVisible(text);
      await t.pumpAndSettle();
      expect(text, findsOneWidget);
      expect(t.widget<Text>(text).maxLines, isNull);
      expect(
        labels(find.text(w.mediaImageDescriptionLabel(1))),
        findsOneWidget,
      );
      expect(f.h.backend.calls('GET', detailPath), hasLength(1));
      expect(f.h.backend.calls('GET', '/api/v1/media/*'), isEmpty);
      expect(t.takeException(), isNull);
    },
  );

  testWidgets(
    'shared grid outside post cards remains unchanged when device preference on',
    (t) async {
      cacheFixtureImages([1]);
      final h = TestHarness();
      addTearDown(h.services.dispose);
      await h.services.store.writeShowImageDescriptions(true);
      await h.boot();
      await pumpScreen(
        t,
        h,
        Scaffold(
          body: PostMediaGrid(
            media: [
              MediaAsset.fromJson(
                Map<String, dynamic>.from(image(1, 'Non-post fixture')),
              ),
            ],
            onTap: (_) {},
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.byType(PostImageDescriptions), findsNothing);
      expect(find.text('Non-post fixture'), findsNothing);
      expect(
        find.byWidgetPredicate(
          (w) => w is Semantics && w.properties.label == 'Non-post fixture',
        ),
        findsOneWidget,
      );
    },
  );
  testWidgets(
    'default-off Arabic enlarged byline wraps full relative date and edited verified metadata',
    (t) async {
      t.view.physicalSize = const Size(320, 480);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      final f = Fixture([]);
      await f.h.services.store.writeLocale('ar');
      await f.h.services.store.writeTextScale(1.4);
      final pagePost = {
        ...post([]),
        'authorId': null,
        'authorHandle': null,
        'authorDisplayName': null,
        'authorPage': {
          'pageId': '22222222-0000-4000-8000-000000000001',
          'slug': 'fixture-page',
          'name': 'صفحة تجريبية موثقة',
          'verified': true,
        },
        'editedAt': '2026-12-12T10:00:00Z',
      };
      f.h.backend.on('GET', detailPath, (_) => pagePost);
      await f.open(t);
      expect(f.h.services.settings.showImageDescriptions, isFalse);
      expect(t.takeException(), isNull);
      await f.detail(t);
      final context = t.element(find.byType(PostDetailScreen));
      final l10n = L10n.of(context);
      final time = relativeTimeOf(
        context,
        DateTime.parse('2026-12-12T09:07:06Z'),
      );
      final headerTime = find.descendant(
        of: find.byType(PostDetailScreen),
        matching: find.text(time),
      );
      expect(headerTime, findsOneWidget);
      expect(t.widget<Text>(headerTime).maxLines, isNull);
      expect(t.widget<Text>(headerTime).overflow, isNull);
      expect(
        find.byWidgetPredicate(
          (w) => w is Semantics && w.properties.label == l10n.postVerifiedPage,
        ),
        findsOneWidget,
      );
      expect(find.textContaining(l10n.postEditedSuffix), findsOneWidget);
      expect(find.text('صفحة تجريبية موثقة'), findsOneWidget);
      expect(t.takeException(), isNull);
    },
  );
  testWidgets(
    'new ordinary feed owner keeps device preference but only current newly visible descriptions',
    (t) async {
      cacheFixtureImages([1, 2]);
      final f = Fixture([image(1, 'Earlier synthetic owner description')]);
      await f.h.services.store.writeShowImageDescriptions(true);
      await f.open(t);
      expect(
        labels(find.text('Earlier synthetic owner description')),
        findsOneWidget,
      );
      f.h.backend
        ..on(
          'GET',
          '/api/v1/users/me',
          (_) => {...viewerProfile, 'userId': 'second-fixture-owner'},
        )
        ..on(
          'GET',
          feedPath,
          (_) => {
            'kind': 'HOME',
            'items': [
              {
                ...post([image(2, 'Current synthetic owner description')]),
                'id': '00000000-0000-4000-8000-000000000002',
              },
            ],
            'nextCursor': null,
            'rankingVersion': 3,
            'followedSharePercent': 0,
          },
        );
      await f.h.services.session.adoptSession(
        const TokenPair(
          accessToken: 'replacement-fixture',
          refreshToken: 'replacement-fixture-refresh',
        ),
      );
      await t.pumpAndSettle();
      expect(
        labels(find.text('Earlier synthetic owner description')),
        findsNothing,
      );
      expect(
        labels(find.text('Current synthetic owner description')),
        findsOneWidget,
      );
      expect(f.h.services.settings.showImageDescriptions, isTrue);
      expect(f.h.storage[storageKey], 'true');
      expect(f.h.backend.calls('GET', '/api/v1/media/*'), isEmpty);
    },
  );

  testWidgets(
    'registered Arabic narrow accessibility toggle is reachable and persists locally',
    (t) async {
      t.view.physicalSize = const Size(320, 480);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      final f = Fixture([]);
      await f.h.services.store.writeLocale('ar');
      await f.open(t);
      await f.accessibility(t);
      final context = t.element(find.byType(AccessibilityScreen));
      expect(Directionality.of(context), TextDirection.rtl);
      final l10n = L10n.of(context);
      final requests = f.h.backend.requests.length;
      await toggle(t);
      expect(find.text(l10n.settingsImageDescriptions), findsOneWidget);
      expect(t.widget<SwitchListTile>(find.byKey(key)).value, isTrue);
      expect(f.h.storage[storageKey], 'true');
      expect(f.h.backend.requests, hasLength(requests));
      expect(t.takeException(), isNull);
    },
  );
}
