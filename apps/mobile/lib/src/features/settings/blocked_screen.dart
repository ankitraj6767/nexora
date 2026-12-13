import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// The block list.
///
/// Unblocking is offered with a stated caveat, because it is the single most misunderstood control in a
/// social product: **unblocking is not undo.** Blocking destroyed the follow edges in both directions and
/// unblocking does not restore them. Somebody expecting their follower back will otherwise conclude the
/// product lost it.
class BlockedScreen extends StatefulWidget {
  const BlockedScreen({super.key});

  @override
  State<BlockedScreen> createState() => _BlockedScreenState();
}

class _BlockedScreenState extends State<BlockedScreen> {
  List<BlockedAccount> _blocked = const [];
  Object? _error;
  bool _loading = true;
  final _busy = <String>{};
  int _generation = 0;
  int? _loadedEpoch;
  String? _loadedActor;

  bool _current(Services services, int epoch, String? actor) =>
      mounted &&
      identical(NexoraScope.of(context), services) &&
      services.api.hasSession &&
      services.api.credentialEpoch == epoch &&
      services.session.status == AuthStatus.signedIn &&
      services.session.isValidated &&
      actor != null &&
      services.session.me?.userId == actor;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final services = NexoraScope.of(context);
    final epoch = services.api.credentialEpoch;
    final actor = services.session.me?.userId;
    final generation = ++_generation;
    setState(() {
      _loading = true;
      _error = null;
      _blocked = const [];
      _loadedActor = null;
      _loadedEpoch = null;
    });
    final blocked = _current(services, epoch, actor)
        ? await services.social.ownBlockedAccounts()
        : null;
    if (!mounted || _generation != generation) return;
    setState(() {
      _loading = false;
      if (blocked == null || !_current(services, epoch, actor)) {
        _error = const FormatException();
      } else {
        _blocked = blocked;
        _loadedEpoch = epoch;
        _loadedActor = actor;
      }
    });
  }

  Future<void> _unblock(BlockedAccount account) async {
    final services = NexoraScope.of(context);
    final epoch = services.api.credentialEpoch;
    final actor = services.session.me?.userId;
    final generation = _generation;
    bool stillSelected() =>
        _current(services, epoch, actor) &&
        _generation == generation &&
        _loadedEpoch == epoch &&
        _loadedActor == actor &&
        _blocked.contains(account);
    if (!stillSelected() || _busy.contains(account.userId)) return;
    final l10n = L10n.of(context);
    final ok = await confirmDestructive(
      context,
      title: l10n.blockedScreenUnblockTitle(account.title),
      message: l10n.blockedScreenUnblockBody,
      confirmLabel: l10n.actionUnblock,
      cancelLabel: l10n.actionCancel,
    );
    if (!ok || !stillSelected() || _busy.contains(account.userId)) return;

    setState(() => _busy.add(account.userId));
    try {
      await services.social.unblock(account.userId);
      if (!stillSelected()) return;
      setState(() => _blocked = _blocked.where((a) => a.userId != account.userId).toList());
      showMessage(context, l10n.blockedScreenUnblocked);
    } catch (error) {
      if (stillSelected()) {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (mounted) setState(() => _busy.remove(account.userId));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final services = NexoraScope.of(context);
    final epoch = _loadedEpoch;
    final currentList =
        epoch != null && _current(services, epoch, _loadedActor);

    return Scaffold(
      appBar: AppBar(title: Text(l10n.settingsBlocked)),
      body: _loading
          ? const LoadingState()
          : _error != null || !currentList
              ? ErrorStateView(
                  error: _error ?? const FormatException(),
                  onRetry: _load,
                )
              : _blocked.isEmpty
                  ? EmptyStateView(
                      title: l10n.blockedScreenEmptyTitle,
                      message: l10n.blockedScreenEmptyBody,
                      icon: Icons.block,
                    )
                  : RefreshIndicator(
                      onRefresh: _load,
                      child: ListView(
                        children: [
                          Padding(
                            padding: const EdgeInsets.all(Space.x16),
                            child: Text(
                              l10n.blockedScreenExplainer,
                              style: TextStyle(color: colors.textMuted, fontSize: 13, height: 1.45),
                            ),
                          ),
                          for (final account in _blocked)
                            ListTile(
                              // Not tappable through to the profile: a blocked account answers 404 in both
                              // directions, so the row would lead to an error screen.
                              leading: Avatar(label: account.title, seed: account.userId),
                              title: Text(
                                account.title,
                                style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
                              ),
                              subtitle: account.handle == null
                                  ? null
                                  : Text('@${account.handle}',
                                      style: TextStyle(color: colors.textMuted, fontSize: 12)),
                              trailing: _busy.contains(account.userId)
                                  ? const SizedBox(
                                      width: 18,
                                      height: 18,
                                      child: CircularProgressIndicator(strokeWidth: 2))
                                  : OutlinedButton(
                                      onPressed: () => _unblock(account),
                                      style: OutlinedButton.styleFrom(
                                        minimumSize: const Size(0, 34),
                                        padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                                        textStyle: const TextStyle(fontSize: 13),
                                      ),
                                      child: Text(l10n.actionUnblock),
                                    ),
                            ),
                          const SizedBox(height: Space.x24),
                        ],
                      ),
                    ),
    );
  }
}
