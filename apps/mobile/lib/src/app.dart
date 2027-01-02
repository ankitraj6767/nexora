import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:go_router/go_router.dart';

import 'l10n/generated/app_localizations.dart';
import 'router.dart';
import 'services/services.dart';
import 'theme/brand.dart';
import 'theme/theme.dart';
import 'widgets/connection_banner.dart';
import 'widgets/splash.dart';

/// The root widget.
///
/// Holds the [Services] container for the app's lifetime, provides it through [NexoraScope], and hands
/// routing to `go_router` — which decides what is on screen from the session state rather than from a
/// navigation stack somebody can get wedged behind.
///
/// Three cross-cutting concerns live here because there is nowhere else they can be applied once:
/// the theme mode, the locale, and the forced-update gate.
class NexoraApp extends StatefulWidget {
  const NexoraApp({super.key, required this.services});

  final Services services;

  @override
  State<NexoraApp> createState() => _NexoraAppState();
}

class _NexoraAppState extends State<NexoraApp> {
  late final GoRouter _router = buildRouter(widget.services);
  bool _updateRequired = false;
  final Stopwatch _startup = Stopwatch()..start();

  /// Backgrounding flushes analytics (§5 of the event schema) and a return after a long absence starts a new
  /// analytics session. The only lifecycle hook in the app, so it lives with the root.
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();

    // A 426 from any request means the server refuses this build entirely, so it is handled once here
    // rather than by each call site. See NexoraApiClient.onUpdateRequired.
    widget.services.api.onUpdateRequired = () {
      if (mounted && !_updateRequired) setState(() => _updateRequired = true);
    };

    // A tapped notification opens what it is about. Pushed rather than replacing the stack, so back
    // returns to wherever the person was.
    widget.services.push.onOpen = (route) {
      // The push payload carries only the route, so the category is not known here.
      widget.services.analytics.record(
        'notification_opened',
        properties: {'channel': 'push'},
      );
      if (mounted) _router.push(route);
    };

    _lifecycle = AppLifecycleListener(
      onHide: () {
        widget.services.analytics.onBackgrounded();
        // Stops the presence heartbeat and signs presence off, so a backgrounded app is not shown online.
        widget.services.presence.onBackground();
      },
      onResume: () {
        widget.services.analytics.onResumed();
        widget.services.presence.onForeground();
      },
    );
    // Legacy feed cleanup does not read content or depend on a signed-in account.
    unawaited(widget.services.store.removeLegacyFeedSnapshots());
    _bootstrap();
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  /// Startup order matters and is worth stating.
  ///
  /// Preferences load **first** and are awaited, so the first frame is already in the chosen theme and
  /// language — otherwise the app visibly flashes from the default appearance into the user's. Only then
  /// does session validation begin, which is the slow part because it makes a network call.
  Future<void> _bootstrap() async {
    await widget.services.settings.load();
    if (!mounted) return;
    setState(() {});
    // Loaded before the session so that anything queued offline is already known when the session
    // controller announces a signed-in state and triggers the drain.
    await widget.services.outbox.load();
    // Before the session, like the outbox: the persisted queue and the last consent reading must be in place
    // when the session announces itself. `app_opened` is strictly necessary and needs no session.
    await widget.services.analytics.load();
    widget.services.analytics.record(
      'app_opened',
      properties: {
        'coldStart': true,
        'startupMs': _startup.elapsedMilliseconds,
      },
    );
    await widget.services.session.bootstrap();
    // Configuration is fetched after the session because most of it describes limits for a signed-in
    // actor, and it must never block reaching the sign-in screen.
    widget.services.config.load();
  }

  @override
  Widget build(BuildContext context) {
    final settings = widget.services.settings;

    return NexoraScope(
      services: widget.services,
      child: ListenableBuilder(
        listenable: settings,
        builder: (context, _) {
          return MaterialApp.router(
            title: Brand.name,
            debugShowCheckedModeBanner: false,
            theme: settings.increasedContrast
                ? nexoraHighContrastLightTheme
                : nexoraLightTheme,
            darkTheme: settings.increasedContrast
                ? nexoraHighContrastDarkTheme
                : nexoraDarkTheme,
            // The platform can always request the increased-contrast
            // variant, even when the device-local app toggle is unset.
            highContrastTheme: nexoraHighContrastLightTheme,
            highContrastDarkTheme: nexoraHighContrastDarkTheme,
            themeMode: settings.themeMode,
            locale: settings.locale,
            localizationsDelegates: const [
              L10n.delegate,
              GlobalMaterialLocalizations.delegate,
              GlobalWidgetsLocalizations.delegate,
              GlobalCupertinoLocalizations.delegate,
            ],
            supportedLocales: L10n.supportedLocales,
            routerConfig: _router,
            builder: (context, child) {
              // The update gate wraps the router rather than being a route, because a refused build must
              // not be navigable away from — every request would fail anyway.
              if (_updateRequired) return const UpdateRequiredScreen();

              // The app's text-size preference composes with the platform's rather than replacing it, so
              // somebody who enlarged text at the OS level keeps that and can still adjust here.
              final media = MediaQuery.of(context);
              return MediaQuery(
                data: media.copyWith(
                  textScaler: media.textScaler.clamp(
                    minScaleFactor: settings.textScale,
                    maxScaleFactor: settings.textScale * 1.4,
                  ),
                ),
                // Above the navigator, so every route — the shell's tabs and everything pushed over them —
                // gets the one connection notice, exactly once.
                child: ConnectionBannerHost(
                  child: child ?? const SizedBox.shrink(),
                ),
              );
            },
          );
        },
      ),
    );
  }
}
