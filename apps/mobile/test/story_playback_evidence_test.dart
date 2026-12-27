import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/stories/story_playback_evidence.dart';

Duration ms(int value) => Duration(milliseconds: value);
bool tick(
  StoryPlaybackEvidence e,
  int position,
  int elapsed, {
  int duration = 1000,
  bool visible = true,
  bool playing = true,
  bool buffering = false,
}) => e.observe(
  position: ms(position),
  duration: ms(duration),
  elapsed: ms(elapsed),
  visible: visible,
  playing: playing,
  buffering: buffering,
);

void main() {
  test(
    'only actual positive continuous visible coverage and native end complete',
    () {
      final e = StoryPlaybackEvidence();
      expect(tick(e, 0, 0), isFalse);
      expect(tick(e, 250, 250), isTrue);
      expect(tick(e, 500, 500), isTrue);
      expect(tick(e, 750, 750), isTrue);
      expect(e.completeAtNativeEnd(), isFalse);
      expect(tick(e, 1000, 1000, playing: false), isTrue);
      expect(e.watched, ms(1000));
      expect(e.completeAtNativeEnd(), isTrue);
    },
  );
  test(
    'seek endpoint jump and first endpoint without playback never count or complete',
    () {
      final e = StoryPlaybackEvidence();
      tick(e, 0, 0);
      expect(tick(e, 1000, 20), isFalse);
      expect(e.watched, Duration.zero);
      expect(e.completeAtNativeEnd(), isFalse);
      final missing = StoryPlaybackEvidence();
      expect(tick(missing, 1000, 1000, playing: false), isFalse);
      expect(missing.completeAtNativeEnd(), isFalse);
    },
  );
  test('background progress gap not counted or reconstructed', () {
    final e = StoryPlaybackEvidence();
    tick(e, 0, 0);
    tick(e, 250, 250);
    expect(tick(e, 750, 750, visible: false), isFalse);
    tick(e, 750, 1000);
    tick(e, 1000, 1250, playing: false);
    expect(e.watched, ms(500));
    expect(e.completeAtNativeEnd(), isFalse);
  });
  test(
    'genuine pause and resume at unchanged position preserves full coverage',
    () {
      final e = StoryPlaybackEvidence();
      tick(e, 0, 0);
      tick(e, 500, 500);
      e.suspend();
      tick(e, 500, 5000);
      tick(e, 1000, 5500, playing: false);
      expect(e.watched, ms(1000));
      expect(e.completeAtNativeEnd(), isTrue);
    },
  );
  test('buffering and duration changes cannot fabricate full playback', () {
    final e = StoryPlaybackEvidence();
    tick(e, 0, 0);
    tick(e, 300, 300);
    tick(e, 600, 600, buffering: true);
    tick(e, 600, 700);
    tick(e, 1000, 1100, playing: false);
    expect(e.watched, ms(700));
    expect(e.completeAtNativeEnd(), isFalse);
    final changed = StoryPlaybackEvidence();
    tick(changed, 0, 0);
    tick(changed, 500, 500);
    tick(changed, 1000, 1000, duration: 1500);
    tick(changed, 1500, 1500, duration: 1500, playing: false);
    expect(changed.completeAtNativeEnd(), isFalse);
  });
  test('backward seek or impossible elapsed interval retires completion', () {
    final e = StoryPlaybackEvidence();
    tick(e, 0, 0);
    tick(e, 500, 500);
    tick(e, 0, 510);
    tick(e, 500, 1010);
    tick(e, 1000, 1510, playing: false);
    expect(e.completeAtNativeEnd(), isFalse);
  });
  test(
    'zero-position extra ticks do not shorten the real playback interval',
    () {
      final e = StoryPlaybackEvidence();
      tick(e, 0, 0);
      tick(e, 0, 200);
      tick(e, 0, 450);
      expect(tick(e, 500, 500), isTrue);
      tick(e, 500, 990);
      expect(tick(e, 1000, 1000, playing: false), isTrue);
      expect(e.watched, ms(1000));
      expect(e.completeAtNativeEnd(), isTrue);
    },
  );
  test(
    'unseen rewind and forward seek cannot accumulate overlapping time into completion',
    () {
      final e = StoryPlaybackEvidence();
      tick(e, 0, 0);
      tick(e, 500, 500);
      e.suspend();
      tick(e, 0, 2000);
      tick(e, 500, 2500);
      e.suspend();
      tick(e, 900, 3000);
      tick(e, 1000, 3100, playing: false);
      expect(e.completeAtNativeEnd(), isFalse);
    },
  );
}
