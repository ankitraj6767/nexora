import 'package:flutter/material.dart';
import 'tokens.dart';

/// Carries the semantic [NexoraColors] onto [ThemeData] so a widget reads `context.colors.surface`
/// rather than branching on brightness itself. A [ThemeExtension] is the supported way to attach a
/// custom palette; it also means an animated theme switch tweens correctly.
@immutable
class NexoraTheme extends ThemeExtension<NexoraTheme> {
  const NexoraTheme(this.colors);

  final NexoraColors colors;

  @override
  NexoraTheme copyWith({NexoraColors? colors}) =>
      NexoraTheme(colors ?? this.colors);

  @override
  NexoraTheme lerp(ThemeExtension<NexoraTheme>? other, double t) {
    // Colours are resolved per frame; a discrete swap is correct here rather than a channel lerp
    // across two entirely different palettes, which would pass through muddy intermediate hues.
    if (other is! NexoraTheme) return this;
    return t < 0.5 ? this : other;
  }
}

/// Convenience access to the semantic palette. `context.colors.accent`.
extension NexoraColorsAccess on BuildContext {
  NexoraColors get colors =>
      Theme.of(this).extension<NexoraTheme>()?.colors ?? NexoraColors.light;
}

/// Builds a [ThemeData] from one [NexoraColors] set. Kept small: the palette does the work, and the
/// component themes only bind the tokens to Material's slots so a stock widget lands on-brand.
ThemeData buildTheme(
  NexoraColors c,
  Brightness brightness, {
  bool increasedContrast = false,
}) {
  final base = ThemeData(brightness: brightness, useMaterial3: true);

  final scheme = ColorScheme(
    brightness: brightness,
    primary: c.accent,
    onPrimary: c.textOnAccent,
    secondary: c.accent,
    onSecondary: c.textOnAccent,
    error: c.danger,
    onError: c.textOnAccent,
    surface: c.surface,
    onSurface: c.text,
    onSurfaceVariant: increasedContrast ? c.text : null,
    outline: increasedContrast ? c.border : null,
    outlineVariant: increasedContrast ? c.borderStrong : null,
  );

  return base.copyWith(
    colorScheme: scheme,
    scaffoldBackgroundColor: c.background,
    canvasColor: c.background,
    dividerColor: c.border,
    extensions: [NexoraTheme(c)],
    textTheme: base.textTheme.apply(
      bodyColor: c.text,
      displayColor: c.text,
      fontFamily: 'Inter',
    ),
    appBarTheme: AppBarTheme(
      backgroundColor: c.surface,
      foregroundColor: c.text,
      elevation: 0,
      scrolledUnderElevation: 0.5,
      surfaceTintColor: Colors.transparent,
      centerTitle: false,
      titleTextStyle: TextStyle(
        color: c.text,
        fontSize: 18,
        fontWeight: FontWeight.w600,
      ),
    ),
    cardTheme: CardThemeData(
      color: c.surface,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(Radii.lg),
        side: BorderSide(color: c.border),
      ),
      margin: EdgeInsets.zero,
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: c.surface,
      hintStyle: TextStyle(color: c.textSubtle),
      contentPadding: const EdgeInsets.symmetric(
        horizontal: Space.x12,
        vertical: Space.x12,
      ),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(Radii.md),
        borderSide: BorderSide(color: c.border),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(Radii.md),
        borderSide: BorderSide(color: c.border),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(Radii.md),
        borderSide: increasedContrast
            ? BorderSide(color: c.focusRing, width: 3)
            : BorderSide(color: c.borderStrong, width: 1.5),
      ),
      errorBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(Radii.md),
        borderSide: BorderSide(color: c.danger),
      ),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        backgroundColor: c.accent,
        foregroundColor: c.textOnAccent,
        minimumSize: const Size.fromHeight(kTapTarget),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(Radii.md),
        ),
        textStyle: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        foregroundColor: c.text,
        side: BorderSide(color: c.border),
        minimumSize: const Size.fromHeight(kTapTarget),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(Radii.md),
        ),
        textStyle: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600),
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(foregroundColor: c.accentText),
    ),
    snackBarTheme: SnackBarThemeData(
      backgroundColor: c.text,
      contentTextStyle: TextStyle(color: c.background),
      behavior: SnackBarBehavior.floating,
    ),
    dividerTheme: DividerThemeData(color: c.border, thickness: 1, space: 1),
    iconTheme: IconThemeData(color: c.textMuted),
  );
}

ThemeData get nexoraLightTheme =>
    buildTheme(NexoraColors.light, Brightness.light);
ThemeData get nexoraDarkTheme => buildTheme(NexoraColors.dark, Brightness.dark);

ThemeData get nexoraHighContrastLightTheme => buildTheme(
  NexoraColors.light.withIncreasedContrast(),
  Brightness.light,
  increasedContrast: true,
);
ThemeData get nexoraHighContrastDarkTheme => buildTheme(
  NexoraColors.dark.withIncreasedContrast(),
  Brightness.dark,
  increasedContrast: true,
);
