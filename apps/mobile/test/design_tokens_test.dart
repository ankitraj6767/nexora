import 'dart:io';
import 'dart:ui';

import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/theme/tokens.dart';

/// Drift test: lib/src/theme/tokens.dart must equal the tokens generated from packages/design-tokens.
///
/// See tool/sync_design_tokens.dart for why the generated file is read from a committed snapshot, and
/// when the snapshot itself is checked against dist/.
void main() {
  const snapshotPath = 'test/fixtures/nexora_tokens.dart.snapshot';
  const distPath = '../../packages/design-tokens/dist/nexora_tokens.dart';
  final generated = File(snapshotPath).readAsStringSync();

  /// `static const name = Color(0xAARRGGBB);` inside `class <className> { … }`.
  Map<String, int> colours(String className) {
    final body = RegExp('class $className \\{([\\s\\S]*?)\\n\\}').firstMatch(generated)?.group(1);
    expect(body, isNotNull, reason: '$className missing from the generated tokens');
    return {
      for (final m in RegExp(r'static const (\w+) = Color\(0x([0-9a-fA-F]{8})\);').allMatches(body!))
        m.group(1)!: int.parse(m.group(2)!, radix: 16),
    };
  }

  /// `static const double name = 12;` inside a class.
  Map<String, double> doubles(String className) {
    final body = RegExp('class $className \\{([\\s\\S]*?)\\n\\}').firstMatch(generated)?.group(1);
    expect(body, isNotNull, reason: '$className missing from the generated tokens');
    return {
      for (final m in RegExp(r'static const double (\w+) = ([0-9.]+);').allMatches(body!))
        m.group(1)!: double.parse(m.group(2)!),
    };
  }

  Map<String, Color> roles(NexoraColors c) => {
        'background': c.background,
        'surface': c.surface,
        'surfaceRaised': c.surfaceRaised,
        'surfaceHover': c.surfaceHover,
        'surfaceSunken': c.surfaceSunken,
        'border': c.border,
        'borderStrong': c.borderStrong,
        'text': c.text,
        'textMuted': c.textMuted,
        'textSubtle': c.textSubtle,
        'textOnAccent': c.textOnAccent,
        'accent': c.accent,
        'accentHover': c.accentHover,
        'accentSubtle': c.accentSubtle,
        'accentText': c.accentText,
        'success': c.success,
        'successSubtle': c.successSubtle,
        'warning': c.warning,
        'warningSubtle': c.warningSubtle,
        'danger': c.danger,
        'dangerHover': c.dangerHover,
        'dangerSubtle': c.dangerSubtle,
        'focusRing': c.focusRing,
        'overlay': c.overlay,
      };

  for (final (label, className, theme) in [
    ('light', 'NxLightColors', NexoraColors.light),
    ('dark', 'NxDarkColors', NexoraColors.dark),
  ]) {
    test('$label colours match the generated tokens, role for role', () {
      final expected = colours(className);
      final actual = roles(theme);
      // Same set of roles: a role added upstream must be added here, and vice versa.
      expect(actual.keys.toSet(), expected.keys.toSet());
      for (final entry in expected.entries) {
        expect(
          actual[entry.key]!.toARGB32().toRadixString(16).padLeft(8, '0'),
          entry.value.toRadixString(16).padLeft(8, '0'),
          reason: '$label.${entry.key} has drifted from packages/design-tokens',
        );
      }
    });
  }

  test('spacing, radii and tap target match the generated tokens', () {
    final space = doubles('NxSpace');
    for (final (name, value) in [
      ('s2', Space.x2),
      ('s4', Space.x4),
      ('s6', Space.x6),
      ('s8', Space.x8),
      ('s12', Space.x12),
      ('s16', Space.x16),
      ('s20', Space.x20),
      ('s24', Space.x24),
      ('s32', Space.x32),
      ('s40', Space.x40),
      ('s48', Space.x48),
      ('s64', Space.x64),
    ]) {
      expect(value, space[name], reason: 'Space.$name has drifted');
    }
    final radius = doubles('NxRadius');
    for (final (name, value) in [
      ('sm', Radii.sm),
      ('md', Radii.md),
      ('lg', Radii.lg),
      ('xl', Radii.xl),
      ('full', Radii.full),
    ]) {
      expect(value, radius[name], reason: 'Radii.$name has drifted');
    }
    expect(kTapTarget, doubles('NxLayout')['tapTarget']);
  });

  test('the committed snapshot matches packages/design-tokens/dist when it has been built', () {
    final dist = File(distPath);
    if (!dist.existsSync()) {
      markTestSkipped('dist/ not built here; the snapshot is checked wherever it is.');
      return;
    }
    expect(
      generated,
      dist.readAsStringSync(),
      reason: 'The snapshot is stale. Run: dart run tool/sync_design_tokens.dart',
    );
  });
}
