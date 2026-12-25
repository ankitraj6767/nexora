import 'dart:async';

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
  final _unconfirmed = <String>{};
  int? _unconfirmedEpoch;
  int _generation = 0;
  int? _loadedEpoch;
  String? _loadedActor;
  late final Services _services;
  ({int epoch, String? owner})? _observedScope;
  StreamSubscription<void>? _credentials;
  final _scopeSignal = ValueNotifier(0);
  bool _confirming = false;

  ({int epoch, String? owner}) _scope() => (
    epoch: _services.api.credentialEpoch,
    owner: _services.api.hasSession &&
        _services.session.status == AuthStatus.signedIn &&
        _services.session.isValidated
      ? _services.session.profileCacheOwner : null,
  );

  void _scopeChanged() {
    if (!mounted) return;
    final scope = _scope();
    if (scope == _observedScope) return;
    _observedScope = scope;
    ++_generation;
    _scopeSignal.value++;
    setState(() {
      _blocked = const [];
      _loadedEpoch = null;
      _loadedActor = null;
      _loading = false;
      _error = const FormatException();
      _busy.clear();
      _unconfirmed.clear();
      _unconfirmedEpoch = null;
      _confirming = false;
    });
  }

  Future<bool> _confirmUnblock(BlockedAccount account, bool Function() current) async {
    if (!current() || _confirming) return false;
    final l10n = L10n.of(context);
    setState(() => _confirming = true);
    try {
      final result = await showDialog<bool>(
        context: context,
        builder: (context) => ValueListenableBuilder<int>(
          valueListenable: _scopeSignal,
          builder: (context, _, _) {
            if (!current()) {
              return AlertDialog(
                content: Text(l10n.deleteAccountScreenSessionChanged),
                actions: [TextButton(
                  onPressed: () => Navigator.of(context).pop(false),
                  child: Text(l10n.actionClose),
                )],
              );
            }
            return AlertDialog(
              title: Text(l10n.blockedScreenUnblockTitle(account.title)),
              content: Text(l10n.blockedScreenUnblockBody),
              actions: [
                TextButton(
                  onPressed: () => Navigator.of(context).pop(false),
                  child: Text(l10n.actionCancel),
                ),
                TextButton(
                  onPressed: () => Navigator.of(context).pop(current()),
                  style: TextButton.styleFrom(foregroundColor: context.colors.danger),
                  child: Text(l10n.actionUnblock),
                ),
              ],
            );
          },
        ),
      );
      return result == true && current();
    } finally {
      if (current()) setState(() => _confirming = false);
    }
  }

  bool _current(Services services, int epoch, String? actor) =>
      mounted &&
      identical(NexoraScope.of(context), services) &&
      services.api.hasSession &&
      services.api.credentialEpoch == epoch &&
      services.session.status == AuthStatus.signedIn &&
      services.session.isValidated &&
      actor != null &&
      services.session.profileCacheOwner == actor && services.session.me?.userId == actor;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _observedScope = _scope();
    _services.session.addListener(_scopeChanged);
    _credentials = _services.api.credentialEpochChanges.listen((_) => _scopeChanged());
    _load();
  }

  @override
  void dispose() {
    _services.session.removeListener(_scopeChanged);
    _credentials?.cancel();
    _scopeSignal.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    if (_busy.isNotEmpty || _confirming) return;
    final services = NexoraScope.of(context);
    final epoch = services.api.credentialEpoch;
    final actor = services.session.profileCacheOwner;
    final generation = ++_generation;
    setState(() {
      _loading = true;
      _error = null;
      _blocked = const [];
      _loadedActor = null;
      _loadedEpoch = null;
      if (_unconfirmedEpoch != epoch) {
        _unconfirmed.clear();
        _unconfirmedEpoch = null;
      }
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
        // Only a positively observed current row may be selected again.
        // Its omission from this bounded list says nothing about the request.
        _unconfirmed.removeAll(blocked.map((row) => row.userId.toLowerCase()));
      }
    });
  }

  Future<void> _unblock(BlockedAccount account) async {
    final services = NexoraScope.of(context);
    final epoch = services.api.credentialEpoch;
    final actor = services.session.profileCacheOwner;
    final generation = _generation;
    bool stillSelected() =>
        _current(services, epoch, actor) &&
        _generation == generation &&
        _loadedEpoch == epoch &&
        _loadedActor == actor &&
        _blocked.contains(account);
    final target = account.userId.toLowerCase();
    if (!stillSelected() || _busy.isNotEmpty || _unconfirmed.contains(target)) return;
    final l10n = L10n.of(context);
    final ok = await _confirmUnblock(account, stillSelected);
    if (!ok || !stillSelected() || _busy.isNotEmpty || _unconfirmed.contains(target)) return;

    setState(() => _busy.add(account.userId));
    try {
      final confirmed = await services.social.confirmOwnUnblock(account.userId);
      if (!mounted || !stillSelected()) return;
      if (!confirmed) {
        setState(() {
          _unconfirmedEpoch = epoch;
          _unconfirmed.add(target);
        });
        return;
      }
      setState(() => _blocked = _blocked.where((a) => a.userId != account.userId).toList());
      showMessage(context, l10n.blockedScreenUnblocked);
    } finally {
      if (_current(services, epoch, actor) && _generation == generation) {
        setState(() => _busy.remove(account.userId));
      }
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
    final unresolved = _unconfirmedEpoch == epoch && _unconfirmed.isNotEmpty;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.settingsBlocked)),
      body: _loading
          ? const LoadingState()
          : _error != null || !currentList
              ? ErrorStateView(
                  error: _error ?? const FormatException(),
                  onRetry: _load,
                )
              : _blocked.isEmpty && !unresolved
                  ? EmptyStateView(
                      title: l10n.blockedScreenEmptyTitle,
                      message: l10n.blockedScreenEmptyBody,
                      icon: Icons.block,
                    )
                  : RefreshIndicator(
                      onRefresh: _load,
                      child: ListView(
                        children: [
                          if (unresolved)
                            Padding(
                              padding: const EdgeInsets.all(Space.x16),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Semantics(
                                    liveRegion: true,
                                    child: Text(l10n.blockedScreenUnblockUnconfirmed),
                                  ),
                                  TextButton(
                                    onPressed: _busy.isEmpty ? _load : null,
                                    child: Text(l10n.blockedScreenCheckList),
                                  ),
                                ],
                              ),
                            ),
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
                                      onPressed: _confirming || _busy.isNotEmpty ||
                                              _unconfirmed.contains(account.userId.toLowerCase())
                                          ? null
                                          : () => _unblock(account),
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
