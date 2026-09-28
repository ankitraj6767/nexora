import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/home/post_card.dart';

import '../test/support/harness.dart';

/// Feed scrolling under load: 400 posts, paged 25 at a time from the scripted API, flung through end to end
/// while frame timings are recorded.
///
/// <h2>What it asserts, and why it is not "p90 under 16 ms"</h2>
/// On `flutter-tester` (the host runner, `flutter test integration_test -d flutter-tester`) there is no GPU, no
/// vsync and a debug-mode JIT, so absolute frame times say little about a phone. The host run therefore asserts
/// only what it can measure honestly: the whole dataset scrolls and paginates without an exception, no single
/// more than [_hostStallAllowance] frames are catastrophes (a build or raster of [_catastropheMs] or more — the order
/// of a synchronous decode, a layout explosion or an unbounded rebuild), and the share of frames over budget stays
/// under [_hostMissedRatio].
/// The `watchPerformance` summary is recorded in the binding's `reportData` under `feed_scroll` either way, so a
/// regression shows up as a changed summary before it fails.
///
/// <h2>The device profile</h2>
/// The budget that matters is a mid-range Android phone in profile mode — the market the product is built for
/// (brief §45; `EVENT_SCHEMA.md` segments performance by `deviceClass` for the same reason). Run:
///
/// ```
/// flutter drive --profile \
///   --driver=test_driver/integration_test.dart \
///   --target=integration_test/feed_scroll_perf_test.dart \
///   --dart-define=NX_PERF_STRICT=true -d <device>
/// ```
///
/// on a 4 GiB, 60 Hz Android device (the reference is a Samsung Galaxy A14 / Redmi 12 class phone, Android 13–14,
/// battery saver off, animations at 1×). With `NX_PERF_STRICT` the test asserts the real budget: 90th-percentile
/// build and raster time under 16 ms each, fewer than 5 % of frames missing it, and no stall at all. See
/// `README.md`, "Performance".
void main() {
  final binding = IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('feed: 400 posts scroll and paginate within the frame budget', (tester) async {
    const strict = bool.fromEnvironment('NX_PERF_STRICT');
    final harness = TestHarness();
    final posts = _dataset(400);
    harness.backend.on('GET', '/api/v1/feed', (request) {
      final before = DateTime.tryParse(request.url.queryParameters['before'] ?? '');
      final start = before == null
          ? 0
          : posts.indexWhere((post) => DateTime.parse(post['createdAt']! as String).isBefore(before));
      final page = start < 0 ? const <Map<String, Object?>>[] : posts.skip(start).take(25).toList();
      final last = page.isEmpty ? null : page.last;
      final more = start >= 0 && start + page.length < posts.length;
      return {
        'kind': 'HOME',
        'items': page,
        'nextCursor': more ? last!['createdAt'] : null,
        'followedSharePercent': 80,
        'rankingVersion': 3,
      };
    });
    harness.backend.on('POST', '/api/v1/feed/impressions', (_) => {'accepted': 0});

    await bootApp(tester, harness);
    expect(find.byType(HomeShell), findsOneWidget);
    await tester.pumpAndSettle();
    expect(find.byType(PostCard), findsWidgets);

    final feed = find.byType(Scrollable).first;
    // Warm-up, outside the measurement: the first card of each kind (text, poll) is the first use of its code,
    // and a debug JIT compiling it is not what this test is about.
    await tester.fling(feed, const Offset(0, -1400), 4000);
    await tester.pumpAndSettle();
    var flings = 0;
    // `watchPerformance` collects the engine's FrameTimings (build and raster, per frame) for the duration of the
    // action and stores a FrameTimingSummarizer summary in `reportData['feed_scroll']`. flutter-tester reports
    // them too, from its software rasterizer.
    await binding.watchPerformance(() async {
      // Flung until every page has been requested, or until the fling budget runs out.
      while (flings < 120 && harness.backend.calls('GET', '/api/v1/feed').length < 16) {
        await tester.fling(feed, const Offset(0, -1400), 4000);
        // Frame by frame rather than settled, so the whole deceleration is rendered and timed.
        for (var frame = 0; frame < 40; frame++) {
          await tester.pump(const Duration(milliseconds: 16));
        }
        flings += 1;
      }
      await tester.pumpAndSettle();
    }, reportKey: 'feed_scroll');

    expect(tester.takeException(), isNull);
    // All sixteen pages were requested: pagination kept up with the scroll.
    expect(harness.backend.calls('GET', '/api/v1/feed').length, greaterThanOrEqualTo(16));

    final summary = Map<String, dynamic>.from(binding.reportData!['feed_scroll'] as Map);
    final frames = summary['frame_count'] as int;
    final missedRatio = ((summary['missed_frame_build_budget_count'] as int) +
            (summary['missed_frame_rasterizer_budget_count'] as int)) /
        (2 * frames);
    // The per-frame arrays are for tooling; the log gets the headline numbers.
    debugPrint('feed_scroll: flings=$flings missed_ratio=${missedRatio.toStringAsFixed(4)} '
        '${{for (final entry in summary.entries) if (entry.value is num) entry.key: entry.value}}');

    expect(frames, greaterThan(200));
    // A catastrophe is a frame that stalls for a quarter of a second or more, in build or raster. One can be a
    // JIT compile or a GC on a loaded host; a pattern of them is a scroll that got structurally heavier.
    final stalls = [
      ...(summary['frame_build_times'] as List).cast<int>(),
      ...(summary['frame_rasterizer_times'] as List).cast<int>(),
    ].where((micros) => micros >= _catastropheMs * 1000).length;
    expect(stalls, lessThanOrEqualTo(strict ? 0 : _hostStallAllowance),
        reason: '$stalls frames stalled for ${_catastropheMs.round()} ms or more');

    if (strict) {
      expect(summary['90th_percentile_frame_build_time_millis'] as num, lessThan(16));
      expect(summary['90th_percentile_frame_rasterizer_time_millis'] as num, lessThan(16));
      expect(missedRatio, lessThan(0.05));
    } else {
      expect(missedRatio, lessThan(_hostMissedRatio), reason: '$missedRatio of frames missed the budget on the host');
    }
  });
}

/// A frame this long is a visible hitch on any device.
const _catastropheMs = 250.0;

/// How many such stalls the host may show: its debug JIT compiles each new code path on first use, and it shares
/// its cores with whatever else the machine is doing. A profile build on a device may show none.
const _hostStallAllowance = 3;

/// The share of frames (build and raster counted separately) allowed over 16 ms on the host. A developer machine
/// measures well under 1 %; the margin absorbs a loaded CI core, and crossing it still means the scroll got heavier.
const _hostMissedRatio = 0.25;

/// Text posts of varied length, a quarter of them with a poll: realistic layout work without network images,
/// which the host runner cannot fetch.
List<Map<String, Object?>> _dataset(int count) {
  final base = DateTime.utc(2026, 9, 28, 12);
  const sentences = [
    'Chai at the corner stall again.',
    'The monsoon finally reached Pune and the whole street came out to watch.',
    'Anyone know a good place to fix a cycle chain near Koramangala? Mine snapped halfway to work this morning.',
    'Three hours of rehearsal for a two-minute song. Worth it.',
  ];
  return [
    for (var i = 0; i < count; i++)
      {
        'id': 'post-$i',
        'authorId': 'author-${i % 37}',
        'authorHandle': 'friend${i % 37}',
        'authorDisplayName': 'Friend ${i % 37}',
        'body': List.generate(1 + i % 4, (n) => sentences[(i + n) % sentences.length]).join(' '),
        'audience': 'PUBLIC',
        'kind': i % 4 == 3 ? 'POLL' : 'TEXT',
        'reactionCount': (i * 7) % 120,
        'commentCount': (i * 3) % 40,
        'shareCount': i % 9,
        'canReply': true,
        'createdAt': base.subtract(Duration(minutes: i)).toIso8601String(),
        if (i % 4 == 3)
          'poll': {
            'id': 'poll-$i',
            'options': [
              {'id': 'o1-$i', 'label': 'Yes', 'voteCount': i % 11},
              {'id': 'o2-$i', 'label': 'No', 'voteCount': i % 5},
            ],
            'totalVotes': i % 11 + i % 5,
            'closesAt': base.add(const Duration(days: 1)).toIso8601String(),
          },
      },
  ];
}
