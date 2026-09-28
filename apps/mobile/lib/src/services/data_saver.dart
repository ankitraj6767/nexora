// Named parameters cannot be private, so the fields are assigned rather than initialised.
// ignore_for_file: prefer_initializing_formals

import 'package:flutter/foundation.dart';

import '../core/connectivity.dart';
import 'settings_controller.dart';

/// Whether to save data right now: the person's choice ([SettingsController.dataSaver]) applied to the
/// connection the device is on ([NetworkStatus.kind]).
///
/// When [active]:
///  - no video autoplays or preloads — the poster shows, a tap plays, and playback is the lowest HLS rung
///    rather than the adaptive master ([MediaAsset.dataSaverPlaybackUrl]);
///  - images ask for the small rendition the media API already produces (480 px) instead of 1080;
///  - link previews show no image, which would be a download from an arbitrary third-party host;
///  - story and reel media is not fetched ahead of being shown.
///
/// A listenable so the surfaces that honour it rebuild when somebody walks off wifi, not only when they
/// next open the screen.
class DataSaver extends ChangeNotifier {
  DataSaver({required SettingsController settings, required NetworkStatus network})
      : _settings = settings,
        _network = network {
    _active = _compute();
    _settings.addListener(_update);
    _network.addListener(_update);
  }

  final SettingsController _settings;
  final NetworkStatus _network;
  late bool _active;

  bool get active => _active;

  bool _compute() => switch (_settings.dataSaver) {
        DataSaverMode.off => false,
        DataSaverMode.always => true,
        DataSaverMode.cellular => _network.isMetered,
      };

  void _update() {
    final next = _compute();
    if (next == _active) return;
    _active = next;
    notifyListeners();
  }

  @override
  void dispose() {
    _settings.removeListener(_update);
    _network.removeListener(_update);
    super.dispose();
  }
}
