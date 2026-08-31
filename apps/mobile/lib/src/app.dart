import 'package:flutter/material.dart';

import 'features/auth/login_screen.dart';
import 'features/home/home_shell.dart';
import 'services/services.dart';
import 'services/session_controller.dart';
import 'theme/brand.dart';
import 'theme/theme.dart';

/// The root widget.
///
/// Holds the [Services] container for the app's lifetime, provides it through [NexoraScope], and swaps
/// the whole tree between a splash, the sign-in stack and the signed-in shell based purely on
/// [SessionController.status]. Routing is a function of auth state rather than a stack somebody can get
/// wedged — a signed-out user cannot end up behind the shell, and a lost session drops out of it.
class NexoraApp extends StatefulWidget {
  const NexoraApp({super.key, required this.services});

  final Services services;

  @override
  State<NexoraApp> createState() => _NexoraAppState();
}

class _NexoraAppState extends State<NexoraApp> {
  @override
  void initState() {
    super.initState();
    // Restore any persisted session and validate it. The result flips status away from `unknown`.
    widget.services.session.bootstrap();
  }

  @override
  Widget build(BuildContext context) {
    return NexoraScope(
      services: widget.services,
      child: MaterialApp(
        title: Brand.name,
        debugShowCheckedModeBanner: false,
        theme: nexoraLightTheme,
        darkTheme: nexoraDarkTheme,
        themeMode: ThemeMode.system,
        home: ListenableBuilder(
          listenable: widget.services.session,
          builder: (context, _) {
            switch (widget.services.session.status) {
              case AuthStatus.unknown:
                return const _Splash();
              case AuthStatus.signedOut:
                return const LoginScreen();
              case AuthStatus.signedIn:
                return const HomeShell();
            }
          },
        ),
      ),
    );
  }
}

/// Shown only while the persisted session is being validated at startup.
class _Splash extends StatelessWidget {
  const _Splash();

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return Scaffold(
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              Brand.name,
              style: Theme.of(context).textTheme.headlineMedium?.copyWith(
                    fontWeight: FontWeight.w700,
                    color: colors.accent,
                  ),
            ),
            const SizedBox(height: 24),
            const CircularProgressIndicator(),
          ],
        ),
      ),
    );
  }
}
