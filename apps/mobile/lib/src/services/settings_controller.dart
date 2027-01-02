import 'package:flutter/material.dart';

import '../core/local_store.dart';

/// When data saver applies. See `DataSaver` for what it changes.
///
///  - [off]: never, whatever the connection.
///  - [cellular]: on mobile data only — the default, because that is where a byte costs somebody money.
///  - [always]: on every connection, for a capped wifi plan or a phone on somebody else's hotspot.
enum DataSaverMode { off, cellular, always }

/// Device-local presentation preferences: appearance, language, motion, contrast, image descriptions, text size and data saver.
///
/// Deliberately **not** server state. Brief §26 puts privacy settings on the server because they are
/// enforcement decisions and a client cannot be trusted with them; these preferences are the opposite — they
/// describe this screen and this person's eyesight, they have no security meaning, and round-tripping
/// them through the API would make the app's own theme depend on connectivity. So they live in
/// [LocalStore] and survive sign-out.
///
/// `null` for [themeMode] and [locale] means "follow the device", which is distinct from having chosen
/// the value the device currently reports: the first tracks a later change to the system setting, the
/// second does not.
class SettingsController extends ChangeNotifier {
  SettingsController(LocalStore store) : _store = store;

  final LocalStore _store;

  ThemeMode _themeMode = ThemeMode.system;
  Locale? _locale;
  bool _reduceMotion = false;
  bool _increasedContrast = false;
  bool _savingContrast = false;
  bool _showImageDescriptions = false;
  bool _savingImageDescriptions = false;
  bool _disposed = false;
  double _textScale = 1.0;
  DataSaverMode _dataSaver = DataSaverMode.cellular;
  bool _loaded = false;

  ThemeMode get themeMode => _themeMode;

  /// Null means "follow the device language".
  Locale? get locale => _locale;

  /// When true, the app suppresses non-essential animation. Honoured alongside the platform's own
  /// accessibility flag rather than instead of it — a user who set it at the OS level should not have
  /// to set it again here, so [prefersReducedMotion] takes the union of the two.
  bool get reduceMotion => _reduceMotion;

  /// True opts in to greater contrast even when the platform has not.
  /// False still respects the platform through MaterialApp's high-contrast themes.
  bool get increasedContrast => _increasedContrast;
  bool get savingContrast => _savingContrast;

  /// Visibly label rendered post images with their supplied descriptions.
  bool get showImageDescriptions => _showImageDescriptions;
  bool get savingImageDescriptions => _savingImageDescriptions;

  /// A multiplier applied on top of the platform text scale, clamped to a range that keeps layouts
  /// intact. Not a replacement for the system setting: it composes with it.
  double get textScale => _textScale;

  /// When data saver applies; [DataSaverMode.cellular] until chosen.
  DataSaverMode get dataSaver => _dataSaver;

  bool get isLoaded => _loaded;

  /// True when either this app's preference or the platform's own accessibility setting asks for less
  /// motion. Screens call this rather than [reduceMotion] so the OS setting is never ignored.
  bool prefersReducedMotion(BuildContext context) =>
      _reduceMotion || MediaQuery.maybeOf(context)?.disableAnimations == true;

  /// Reads the persisted values. Called once at startup, before the first frame that depends on them,
  /// so the app does not visibly flash from the default appearance into the chosen one.
  Future<void> load() async {
    final mode = await _store.readThemeMode();
    final tag = await _store.readLocale();
    final motion = await _store.readReduceMotion();
    final contrast = await _store.readIncreasedContrast();
    final descriptions = await _store.readShowImageDescriptions();
    final scale = await _store.readTextScale();
    final saver = await _store.readDataSaver();

    _themeMode = switch (mode) {
      'light' => ThemeMode.light,
      'dark' => ThemeMode.dark,
      _ => ThemeMode.system,
    };
    _locale = tag == null || tag.isEmpty ? null : _parseTag(tag);
    _reduceMotion = motion ?? false;
    _increasedContrast = contrast ?? false;
    _showImageDescriptions = descriptions ?? false;
    _textScale = _clampScale(scale ?? 1.0);
    _dataSaver = DataSaverMode.values.firstWhere(
      (mode) => mode.name == saver,
      orElse: () => DataSaverMode.cellular,
    );
    _loaded = true;
    notifyListeners();
  }

  Future<void> setThemeMode(ThemeMode mode) async {
    if (_themeMode == mode) return;
    _themeMode = mode;
    notifyListeners();
    await _store.writeThemeMode(switch (mode) {
      ThemeMode.light => 'light',
      ThemeMode.dark => 'dark',
      ThemeMode.system => 'system',
    });
  }

  /// Pass null to follow the device language.
  Future<void> setLocale(Locale? locale) async {
    if (_locale == locale) return;
    _locale = locale;
    notifyListeners();
    await _store.writeLocale(locale?.toLanguageTag());
  }

  Future<void> setReduceMotion(bool value) async {
    if (_reduceMotion == value) return;
    _reduceMotion = value;
    notifyListeners();
    await _store.writeReduceMotion(value);
  }

  /// Apply the preference only after its local write succeeds. While a
  /// write is pending, disable further toggles instead of racing writes.
  Future<bool> setIncreasedContrast(bool value) async {
    if (_disposed || _savingContrast) return false;
    if (_increasedContrast == value) return true;
    _savingContrast = true;
    notifyListeners();
    try {
      await _store.writeIncreasedContrast(value);
      _increasedContrast = value;
      return true;
    } catch (_) {
      return false;
    } finally {
      _savingContrast = false;
      if (!_disposed) notifyListeners();
    }
  }

  /// Publish only a successfully stored local choice. No account/API change.
  Future<bool> setShowImageDescriptions(bool value) async {
    if (_disposed || _savingImageDescriptions) return false;
    if (_showImageDescriptions == value) return true;
    _savingImageDescriptions = true;
    notifyListeners();
    try {
      await _store.writeShowImageDescriptions(value);
      if (_disposed) return false;
      _showImageDescriptions = value;
      return true;
    } catch (_) {
      return false;
    } finally {
      _savingImageDescriptions = false;
      if (!_disposed) notifyListeners();
    }
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }

  Future<void> setTextScale(double value) async {
    final next = _clampScale(value);
    if (_textScale == next) return;
    _textScale = next;
    notifyListeners();
    await _store.writeTextScale(next);
  }

  Future<void> setDataSaver(DataSaverMode mode) async {
    if (_dataSaver == mode) return;
    _dataSaver = mode;
    notifyListeners();
    await _store.writeDataSaver(mode.name);
  }

  /// 0.85–1.4. The ceiling is not arbitrary: past roughly 1.4 the feed's two-line author row wraps to
  /// three and the action bar loses its labels, so the honest options are to cap the multiplier or to
  /// build a second layout. Capping is the one that does not ship a broken screen.
  static double _clampScale(double value) => value.clamp(0.85, 1.4);

  static Locale _parseTag(String tag) {
    final parts = tag.split(RegExp('[-_]'));
    if (parts.length >= 2 && parts[1].isNotEmpty) {
      return Locale(parts[0], parts[1]);
    }
    return Locale(parts[0]);
  }
}
