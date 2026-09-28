import 'dart:async';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/foundation.dart';

/// Where "does this device have a network at all" comes from.
///
/// An interface rather than `Connectivity()` directly so widget and integration tests can drive the edge
/// that matters — offline to online — without a platform channel.
abstract class ConnectivitySource {
  /// Emits `true` when the device has any network interface up, `false` when it has none.
  Stream<bool> get changes;

  /// The current state, or null when the platform cannot say.
  Future<bool?> current();
}

/// What kind of network the device is on, as far as the platform says.
///
/// Only [cellular] is treated as metered. That is a simplification with a known edge — a phone tethered to
/// another phone's hotspot reports wifi — but it is the signal the platform actually gives, and data saver's
/// "on mobile data" setting means exactly this.
enum NetworkKind { wifi, cellular, ethernet, other, none, unknown }

/// The interface type, for data saver and the analytics context. Separate from [ConnectivitySource] so a
/// source that only knows online/offline (a test fake) does not have to invent a type.
abstract class NetworkKindSource {
  Stream<NetworkKind> get kinds;

  Future<NetworkKind> currentKind();
}

/// `connectivity_plus`, reduced to one boolean.
///
/// The plugin reports *interfaces* (wifi, mobile, ethernet, vpn…), not reachability: a phone on a captive
/// portal's wifi is "connected" and can reach nothing. So this is only trusted in one direction. `none` is
/// definitive — there is no route anywhere — and flips the app offline immediately rather than waiting for a
/// request to time out. Anything else only means "worth trying again", which [NetworkStatus] turns into a
/// probe and an outbox drain; the API client's own reachability signal still decides whether the banner
/// clears.
class PlatformConnectivity implements ConnectivitySource, NetworkKindSource {
  PlatformConnectivity([Connectivity? connectivity]) : _connectivity = connectivity ?? Connectivity();

  final Connectivity _connectivity;

  static bool _online(List<ConnectivityResult> results) =>
      results.any((result) => result != ConnectivityResult.none);

  @override
  Stream<bool> get changes {
    try {
      return _connectivity.onConnectivityChanged.map(_online).handleError((Object _) {});
    } catch (_) {
      // No plugin on this target (a unit-test binding, an unsupported desktop). Reachability inference
      // from failed requests still works; only the fast offline edge is lost.
      return const Stream<bool>.empty();
    }
  }

  @override
  Future<bool?> current() async {
    try {
      return _online(await _connectivity.checkConnectivity());
    } catch (_) {
      return null;
    }
  }

  /// The most specific interface up. Cellular wins over "other" (a VPN over mobile data is still mobile data),
  /// and wifi or ethernet win over cellular, because a phone on both routes over wifi.
  static NetworkKind _kind(List<ConnectivityResult> results) {
    if (results.contains(ConnectivityResult.wifi)) return NetworkKind.wifi;
    if (results.contains(ConnectivityResult.ethernet)) return NetworkKind.ethernet;
    if (results.contains(ConnectivityResult.mobile)) return NetworkKind.cellular;
    if (results.isEmpty || results.every((result) => result == ConnectivityResult.none)) {
      return NetworkKind.none;
    }
    return NetworkKind.other;
  }

  @override
  Stream<NetworkKind> get kinds {
    try {
      return _connectivity.onConnectivityChanged.map(_kind).handleError((Object _) {});
    } catch (_) {
      return const Stream<NetworkKind>.empty();
    }
  }

  @override
  Future<NetworkKind> currentKind() async {
    try {
      return _kind(await _connectivity.checkConnectivity());
    } catch (_) {
      return NetworkKind.unknown;
    }
  }
}

/// A source that never reports anything — for tests that do not care about connectivity.
class SilentConnectivity implements ConnectivitySource {
  const SilentConnectivity();

  @override
  Stream<bool> get changes => const Stream<bool>.empty();

  @override
  Future<bool?> current() async => null;
}

/// One answer to "are we online?", combining the two signals the app has.
///
///  - **The device's interfaces** ([reportDevice], from [ConnectivitySource]). Fast and definitive when it
///    says *offline*; merely a hint when it says *online*.
///  - **The API's reachability** ([reportApi], from `NexoraApiClient.onReachabilityChanged`). Slow — it
///    only changes when a request succeeds or fails — but it is the truth about whether Nexora answers.
///
/// Online means both agree. Before this existed the shell overwrote the API client's single reachability
/// callback, which silently unhooked the outbox drain the services container had attached to it; a
/// listenable with any number of listeners is what fixes that rather than a second callback slot.
class NetworkStatus extends ChangeNotifier {
  bool _deviceOnline = true;
  bool _apiReachable = true;
  NetworkKind _kind = NetworkKind.unknown;

  /// The interface type, when the platform reports one. `unknown` until it does.
  NetworkKind get kind => _kind;

  /// Whether the connection costs the user per byte. Cellular only; see [NetworkKind].
  bool get isMetered => _kind == NetworkKind.cellular;

  void reportKind(NetworkKind kind) {
    if (_kind == kind) return;
    _kind = kind;
    notifyListeners();
  }

  /// Fires when the device regains an interface, before the API has confirmed anything. The services
  /// container uses it to probe and drain.
  final _deviceRegained = StreamController<void>.broadcast();

  bool get isOnline => _deviceOnline && _apiReachable;

  /// True when the phone itself reports no network, as opposed to the server being unreachable.
  bool get deviceOffline => !_deviceOnline;

  Stream<void> get deviceRegained => _deviceRegained.stream;

  void reportDevice(bool online) {
    if (_deviceOnline == online) return;
    final wasOnline = isOnline;
    _deviceOnline = online;
    if (online) _deviceRegained.add(null);
    if (wasOnline != isOnline) notifyListeners();
  }

  void reportApi(bool reachable) {
    if (_apiReachable == reachable) return;
    final wasOnline = isOnline;
    _apiReachable = reachable;
    // A request just succeeded, so the device evidently has a route whatever the plugin last said.
    if (reachable) _deviceOnline = true;
    if (wasOnline != isOnline) notifyListeners();
  }

  @override
  void dispose() {
    _deviceRegained.close();
    super.dispose();
  }

  @visibleForTesting
  bool get apiReachable => _apiReachable;
}
