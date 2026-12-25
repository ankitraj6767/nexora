import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/reels/reel_watch_progress.dart';
import 'package:nexora_mobile/src/models/short_video.dart';
import 'support/harness.dart';

void main() {
  test(
    'real continuous samples emit start, quarters, completion and one natural replay',
    () {
      final track = ReelWatchProgress();
      final events = <WatchEvent>[];
      for (var t = 0; t <= 10000; t += 250) {
        events.addAll(
          track.observe(
            positionMs: t,
            durationMs: 10000,
            monotonicMs: t,
            playing: true,
          ),
        );
      }
      expect(events, [
        WatchEvent.start,
        WatchEvent.quarter,
        WatchEvent.half,
        WatchEvent.threeQuarter,
        WatchEvent.complete,
      ]);
      expect(track.watchedMs, 10000);
      expect(track.completionRatio, 1);
      expect(
        track.observe(
          positionMs: 250,
          durationMs: 10000,
          monotonicMs: 10250,
          playing: true,
        ),
        [WatchEvent.replay],
      );
    },
  );
  test(
    'resume, seeking, buffering and inactive gap do not manufacture milestones',
    () {
      final track = ReelWatchProgress();
      expect(
        track.observe(
          positionMs: 9000,
          durationMs: 10000,
          monotonicMs: 0,
          playing: true,
        ),
        isEmpty,
      );
      expect(
        track.observe(
          positionMs: 9500,
          durationMs: 10000,
          monotonicMs: 500,
          playing: true,
        ),
        [WatchEvent.start],
      );
      expect(
        track.observe(
          positionMs: 10000,
          durationMs: 10000,
          monotonicMs: 1000,
          playing: true,
        ),
        isEmpty,
      );
      expect(track.completed, isFalse);
      expect(track.watchedMs, 1000);
      track.discontinuity();
      expect(
        track.observe(
          positionMs: 10000,
          durationMs: 10000,
          monotonicMs: 1200,
          playing: true,
        ),
        isEmpty,
      );
      expect(
        track.observe(
          positionMs: 100,
          durationMs: 10000,
          monotonicMs: 1300,
          playing: true,
        ),
        isEmpty,
      );
      expect(
        track.observe(
          positionMs: 9000,
          durationMs: 10000,
          monotonicMs: 1400,
          playing: true,
        ),
        isEmpty,
      );
      expect(
        track.observe(
          positionMs: 10000,
          durationMs: 10000,
          monotonicMs: 5000,
          playing: false,
        ),
        isEmpty,
      );
      expect(track.completed, isFalse);
    },
  );
  test('paused position jump resets previous verified segment', () {
    final track = ReelWatchProgress();
    for (var t = 0; t <= 7500; t += 250) {
      track.observe(
        positionMs: t,
        durationMs: 10000,
        monotonicMs: t,
        playing: true,
      );
    }
    track.pause();
    track.observe(
      positionMs: 0,
      durationMs: 10000,
      monotonicMs: 8000,
      playing: true,
    );
    for (var t = 250; t <= 3000; t += 250) {
      track.observe(
        positionMs: t,
        durationMs: 10000,
        monotonicMs: 8000 + t,
        playing: true,
      );
    }
    expect(track.completed, isFalse);
    expect(track.completionRatio, .3);
  });
  test(
    'watch HTTP uses exact server event type and position-only pause',
    () async {
      final h = TestHarness();
      await h.boot();
      addTearDown(h.services.dispose);
      const path = '/api/v1/shortvideos/reel/watch';
      h.backend.on('POST', path, (_) => {'accepted': 1});
      await h.services.stories.recordWatch(
        'reel',
        event: WatchEvent.quarter,
        positionMs: 2500,
        watchedMs: 2500,
        completionRatio: .25,
        autoplay: false,
        metered: true,
      );
      await h.services.stories.recordWatch(
        'reel',
        event: WatchEvent.pause,
        positionMs: 3000,
      );
      final sent = h.backend.calls('POST', path);
      expect(jsonDecode(sent.first.body), {
        'events': [
          {
            'type': 'P25',
            'watchedMs': 2500,
            'completionRatio': .25,
            'autoplay': false,
            'metered': true,
          },
        ],
        'positionMs': 2500,
      });
      expect(jsonDecode(sent.last.body), {'events': [], 'positionMs': 3000});
    },
  );
}
