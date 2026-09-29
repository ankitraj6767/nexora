import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/invite.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';
import '../../theme/brand.dart';

/// Where an invite link lands: `/join/:token`, the same path the web client serves, so a shared
/// `https://…/join/{token}` opens here when the app handles the link.
///
/// Shows who sent the invite (`GET /api/v1/invites/{token}`) and hands the token to registration, which
/// sends it as `inviteToken`. Every dead link — unknown, revoked, expired, used up, or an inviter who is
/// no longer active — is the same 404 from the server, and it gets one friendly state here: the app cannot
/// tell those apart, and must not pretend to.
///
/// Reachable signed in too. The link is for creating an account, so a signed-in person is told so and
/// offered the inviter's profile instead of a registration form they cannot use.
class JoinScreen extends StatefulWidget {
  const JoinScreen({super.key, required this.token});

  final String token;

  /// The server's own shape for a token (`AuthRequests.RegisterRequest.inviteToken`). Anything else cannot
  /// be one, so it is shown as invalid without a request.
  static final _tokenShape = RegExp(r'^[A-Za-z0-9_-]{1,64}$');

  @override
  State<JoinScreen> createState() => _JoinScreenState();
}

class _JoinScreenState extends State<JoinScreen> {
  InvitePreview? _preview;
  Object? _error;
  bool _invalid = false;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    if (!JoinScreen._tokenShape.hasMatch(widget.token)) {
      setState(() {
        _invalid = true;
        _loading = false;
      });
      return;
    }
    setState(() {
      _loading = true;
      _error = null;
      _invalid = false;
    });
    try {
      final preview = await NexoraScope.of(context).invites.preview(widget.token);
      if (!mounted) return;
      setState(() {
        _preview = preview;
        _loading = false;
      });
    } on ApiException catch (error) {
      if (!mounted) return;
      setState(() {
        _invalid = error.isNotFound;
        _error = error.isNotFound ? null : error;
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  void _register({bool withInvite = true}) {
    final query = withInvite ? '?invite=${Uri.encodeQueryComponent(widget.token)}' : '';
    context.push('/register$query');
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final signedIn = NexoraScope.of(context).session.status == AuthStatus.signedIn;
    return Scaffold(
      appBar: AppBar(title: Text(l10n.joinTitle)),
      body: SafeArea(child: _body(context, l10n, signedIn)),
    );
  }

  Widget _body(BuildContext context, L10n l10n, bool signedIn) {
    if (_loading) return const LoadingState();

    if (_invalid) {
      return EmptyStateView(
        icon: Icons.link_off,
        title: l10n.joinInvalidTitle,
        message: l10n.joinInvalidBody,
        action: signedIn
            ? FilledButton(onPressed: () => context.go('/feed'), child: Text(l10n.joinGoToFeed))
            : FilledButton(
                onPressed: () => _register(withInvite: false),
                child: Text(l10n.authCreateAccount),
              ),
      );
    }

    final error = _error;
    if (error != null) {
      final rateLimited = error is ApiException && error.status == 429;
      return rateLimited
          ? EmptyStateView(
              icon: Icons.hourglass_empty,
              title: l10n.stateErrorTitle,
              message: l10n.joinRateLimited,
              action: OutlinedButton(onPressed: _load, child: Text(l10n.actionRetry)),
            )
          : ErrorStateView(error: error, onRetry: _load);
    }

    final preview = _preview!;
    final colors = context.colors;
    final name = preview.displayName.isEmpty ? (preview.handle ?? '') : preview.displayName;

    return SingleChildScrollView(
      padding: const EdgeInsets.all(Space.x24),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 420),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const SizedBox(height: Space.x16),
              Center(
                child: Avatar(label: name, seed: preview.handle ?? name, size: 72, image: preview.avatar),
              ),
              const SizedBox(height: Space.x16),
              Text(
                l10n.joinInvitedBy(name, Brand.name),
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.titleLarge,
              ),
              if (preview.handle != null) ...[
                const SizedBox(height: Space.x4),
                Text(
                  '@${preview.handle}',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: colors.textMuted),
                ),
              ],
              const SizedBox(height: Space.x24),
              if (signedIn) ...[
                Text(l10n.joinSignedInTitle,
                    textAlign: TextAlign.center, style: Theme.of(context).textTheme.titleMedium),
                const SizedBox(height: Space.x8),
                Text(
                  l10n.joinSignedInBody(name, Brand.name),
                  textAlign: TextAlign.center,
                  style: TextStyle(color: colors.textMuted),
                ),
                const SizedBox(height: Space.x24),
                // The profile only when the preview named a handle: without one the inviter's profile is not
                // visible to a stranger, and the route would open on a refusal.
                if (preview.handle != null)
                  FilledButton(
                    onPressed: () => context.push('/u/${Uri.encodeComponent(preview.handle!)}'),
                    child: Text(l10n.joinViewProfile),
                  ),
                const SizedBox(height: Space.x8),
                OutlinedButton(onPressed: () => context.go('/feed'), child: Text(l10n.joinGoToFeed)),
              ] else ...[
                Text(
                  l10n.joinFollowNote(name),
                  textAlign: TextAlign.center,
                  style: TextStyle(color: colors.textMuted, height: 1.4),
                ),
                const SizedBox(height: Space.x24),
                FilledButton(onPressed: _register, child: Text(l10n.authCreateAccount)),
                const SizedBox(height: Space.x8),
                OutlinedButton(
                  onPressed: () => context.push('/login'),
                  child: Text(l10n.joinHaveAccount),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
