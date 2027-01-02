import 'package:flutter/widgets.dart';

/// The design tokens, mirrored from `packages/design-tokens`.
///
/// This is a deliberate transcription rather than a shared artefact: a Flutter app cannot import a
/// TypeScript module, so the same discipline the web preset enforces is reproduced here. The values
/// are the semantic roles from `color.ts`, the spacing grid from `scale.ts`, and the radii and type
/// scale alongside them. If a value is missing it belongs here, not inline in a widget — the same
/// closed-set rule that stops a codebase accumulating fourteen slightly different card paddings.
///
/// Colours are held as two [NexoraColors] sets, light and dark, and resolved through the theme. A
/// widget reads `context.colors.surface`, never a raw hex, so switching theme themes it for free.

/// One theme's worth of semantic colour roles. Names match the web `SemanticColors` interface.
@immutable
class NexoraColors {
  const NexoraColors({
    required this.background,
    required this.surface,
    required this.surfaceRaised,
    required this.surfaceHover,
    required this.surfaceSunken,
    required this.border,
    required this.borderStrong,
    required this.text,
    required this.textMuted,
    required this.textSubtle,
    required this.textOnAccent,
    required this.accent,
    required this.accentHover,
    required this.accentSubtle,
    required this.accentText,
    required this.success,
    required this.successSubtle,
    required this.warning,
    required this.warningSubtle,
    required this.danger,
    required this.dangerHover,
    required this.dangerSubtle,
    required this.focusRing,
    required this.overlay,
  });

  final Color background;
  final Color surface;
  final Color surfaceRaised;
  final Color surfaceHover;
  final Color surfaceSunken;
  final Color border;
  final Color borderStrong;
  final Color text;
  final Color textMuted;
  final Color textSubtle;
  final Color textOnAccent;
  final Color accent;
  final Color accentHover;
  final Color accentSubtle;
  final Color accentText;
  final Color success;
  final Color successSubtle;
  final Color warning;
  final Color warningSubtle;
  final Color danger;
  final Color dangerHover;
  final Color dangerSubtle;
  final Color focusRing;
  final Color overlay;

  /// Light theme, transcribed from `color.ts`'s `light`.
  static const NexoraColors light = NexoraColors(
    background: Color(0xFFF8F9FB),
    surface: Color(0xFFFFFFFF),
    surfaceRaised: Color(0xFFFFFFFF),
    surfaceHover: Color(0xFFF1F3F7),
    surfaceSunken: Color(0xFFF1F3F7),
    border: Color(0xFFE4E7EE),
    borderStrong: Color(0xFFCFD4E0),
    text: Color(0xFF171B27),
    textMuted: Color(0xFF4E5568),
    textSubtle: Color(0xFF666E82),
    textOnAccent: Color(0xFFFFFFFF),
    accent: Color(0xFF6360E8),
    accentHover: Color(0xFF4B47D6),
    accentSubtle: Color(0xFFF1F0FE),
    accentText: Color(0xFF3D39B4),
    success: Color(0xFF0A8E70),
    successSubtle: Color(0xFFEDFCF6),
    warning: Color(0xFFD97706),
    warningSubtle: Color(0xFFFFFBEB),
    danger: Color(0xFFE5361A),
    dangerHover: Color(0xFFC12812),
    dangerSubtle: Color(0xFFFFF1EE),
    focusRing: Color(0xFF6360E8),
    overlay: Color(0x8C171B27),
  );

  /// Dark theme, transcribed from `color.ts`'s `dark`. The accent moves to a lighter step (400)
  /// because Iris 500 on near-black falls under 4.5:1 — the single most common dark-mode contrast bug.
  static const NexoraColors dark = NexoraColors(
    background: Color(0xFF0E1118),
    surface: Color(0xFF171B27),
    surfaceRaised: Color(0xFF242938),
    surfaceHover: Color(0xFF242938),
    surfaceSunken: Color(0xFF000000),
    border: Color(0xFF242938),
    borderStrong: Color(0xFF3A4054),
    text: Color(0xFFF1F3F7),
    textMuted: Color(0xFF9AA2B6),
    textSubtle: Color(0xFF8A92A6),
    textOnAccent: Color(0xFF0E1118),
    accent: Color(0xFF8B87F1),
    accentHover: Color(0xFFADAAF7),
    accentSubtle: Color(0xFF1A1848),
    accentText: Color(0xFFADAAF7),
    success: Color(0xFF3BCD9F),
    successSubtle: Color(0xFF032A24),
    warning: Color(0xFFFBBF24),
    warningSubtle: Color(0xFF451A03),
    danger: Color(0xFFFD7259),
    dangerHover: Color(0xFFFFA18E),
    dangerSubtle: Color(0xFF470D06),
    focusRing: Color(0xFF8B87F1),
    overlay: Color(0xB3000000),
  );

  /// Increased contrast follows the selected light/dark palette rather
  /// than introducing another hue system. Muted copy uses full text, and
  /// boundary/focus colours use the existing readable muted foreground.
  /// The normal semantic palette is unchanged.
  NexoraColors withIncreasedContrast() => NexoraColors(
    background: background,
    surface: surface,
    surfaceRaised: surfaceRaised,
    surfaceHover: surfaceHover,
    surfaceSunken: surfaceSunken,
    border: textMuted,
    borderStrong: textMuted,
    text: text,
    textMuted: text,
    textSubtle: text,
    textOnAccent: textOnAccent,
    accent: accent,
    accentHover: accentHover,
    accentSubtle: accentSubtle,
    accentText: accentText,
    success: success,
    successSubtle: successSubtle,
    warning: warning,
    warningSubtle: warningSubtle,
    danger: danger,
    dangerHover: dangerHover,
    dangerSubtle: dangerSubtle,
    focusRing: textMuted,
    overlay: overlay,
  );

  /// Reaction colours keyed by the type names the API serves from `reactions_type`. Incomplete by
  /// design — a client falls back to [accent] for an unrecognised type rather than failing to render.
  static const Map<String, Color> reaction = {
    'LIKE': Color(0xFF6360E8),
    'LOVE': Color(0xFFF85639),
    'LAUGH': Color(0xFFFBBF24),
    'WOW': Color(0xFFF59E0B),
    'SAD': Color(0xFF666E82),
    'SUPPORT': Color(0xFF16A886),
  };
}

/// Spacing, on the same 4px grid as `scale.ts`. Named by pixel value, unambiguous at the call site.
class Space {
  const Space._();
  static const double x2 = 2;
  static const double x4 = 4;
  static const double x6 = 6;
  static const double x8 = 8;
  static const double x12 = 12;
  static const double x16 = 16;
  static const double x20 = 20;
  static const double x24 = 24;
  static const double x32 = 32;
  static const double x40 = 40;
  static const double x48 = 48;
  static const double x64 = 64;
}

/// Corner radii, matching `scale.ts`. `lg` for cards, `full` for avatars and pills.
class Radii {
  const Radii._();
  static const double sm = 4;
  static const double md = 8;
  static const double lg = 12;
  static const double xl = 16;
  static const double full = 999;
}

/// The minimum interactive target, 44px, from WCAG 2.5.5. A floor, not a suggestion.
const double kTapTarget = 44;
