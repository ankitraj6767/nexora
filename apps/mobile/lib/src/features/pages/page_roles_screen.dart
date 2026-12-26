import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/api_exception.dart';
import '../../services/session_controller.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/page_profile.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';
import '../../widgets/user_picker.dart';

/// Current admin's bounded visible role roster, not a complete membership census.
class PageRolesScreen extends StatefulWidget {
  const PageRolesScreen({super.key, required this.pageId});
  final String pageId;
  @override
  State<PageRolesScreen> createState() => _PageRolesScreenState();
}

const pageRoles = ['ADMIN', 'EDITOR', 'ANALYST'];

class _PageRolesScreenState extends State<PageRolesScreen> {
  late final Services _services;
  late String _target;
  String? _owner;
  late int _epoch, _session;
  int _generation = 0;
  bool _visible = true,
      _deferred = false,
      _loading = true,
      _busy = false,
      _review = false,
      _denied = false;
  PageProfile? _page;
  List<PageMember> _members = const [];
  Object? _error;
  StreamSubscription<void>? _credentials;
  ValueNotifier<bool> _retired = ValueNotifier(false);
  final List<ValueNotifier<bool>> _oldSignals = [];

  String? get _actor =>
      _services.api.hasSession &&
          _services.session.isValidated &&
          _services.session.status == AuthStatus.signedIn
      ? _services.session.profileCacheOwner
      : null;
  bool get _ownsScope =>
      mounted &&
      _owner != null &&
      _owner == _actor &&
      _epoch == _services.api.credentialEpoch &&
      _session == _services.api.sessionGeneration &&
      _target == widget.pageId;
  bool _current(int generation, String target) =>
      _ownsScope && generation == _generation && target == _target;
  bool _selected(PageProfile page, int generation) =>
      _current(generation, page.id) &&
      identical(_page, page) &&
      page.isAdmin &&
      !_loading &&
      !_review &&
      !_denied;
  bool _eligible(PageProfile page, String userId) =>
      userId.isNotEmpty && userId != _owner && userId != page.ownerUserId;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _actor;
    _target = widget.pageId;
    _epoch = _services.api.credentialEpoch;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_sync);
    _credentials = _services.api.credentialEpochChanges.listen((_) => _sync());
    _load();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _visible =
        TickerMode.valuesOf(context).enabled &&
        (ModalRoute.isCurrentOf(context) ?? true);
    if (_visible && _deferred) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _visible && _deferred && _ownsScope) _load();
      });
    }
  }

  @override
  void didUpdateWidget(PageRolesScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.pageId != widget.pageId) _sync();
  }

  void _retireProjection() {
    _generation++;
    _retired.value = true;
    _oldSignals.add(_retired);
    _retired = ValueNotifier(false);
  }

  void _sync() {
    if (!mounted) return;
    final actor = _actor,
        epoch = _services.api.credentialEpoch,
        session = _services.api.sessionGeneration,
        target = widget.pageId;
    if (actor == _owner &&
        epoch == _epoch &&
        session == _session &&
        target == _target) {
      return;
    }
    _retireProjection();
    setState(() {
      _owner = actor;
      _epoch = epoch;
      _session = session;
      _target = target;
      _page = null;
      _members = const [];
      _error = null;
      _loading = false;
      _busy = false;
      _review = false;
      _denied = false;
      _deferred = actor != null && !_visible;
    });
    if (actor != null && _visible) _load();
  }

  @override
  void dispose() {
    _services.session.removeListener(_sync);
    _credentials?.cancel();
    _retired.value = true;
    _retired.dispose();
    for (final signal in _oldSignals) {
      signal.dispose();
    }
    super.dispose();
  }

  Future<void> _load() async {
    if (!_ownsScope) {
      if (mounted) setState(() => _loading = false);
      return;
    }
    _retireProjection();
    final generation = _generation, target = _target;
    setState(() {
      _loading = true;
      _busy = false;
      _page = null;
      _members = const [];
      _error = null;
      _review = false;
      _denied = false;
      _deferred = false;
    });
    try {
      final page = await _services.pages.byIdExact(target);
      if (!_current(generation, target)) return;
      if (!page.isAdmin) {
        setState(() {
          _denied = true;
          _loading = false;
        });
        return;
      }
      final roster = await _services.pages.members(target);
      if (!_current(generation, target)) return;
      setState(() {
        _page = page;
        _members = roster;
        _loading = false;
      });
    } catch (error) {
      if (!_current(generation, target)) return;
      setState(() {
        _denied = error is ApiException && error.isForbidden;
        _error = _denied ? null : error;
        _loading = false;
      });
    }
  }

  PageMember? _find(List<PageMember> rows, String id) {
    for (final row in rows) {
      if (row.userId == id) return row;
    }
    return null;
  }

  bool _sameMember(PageMember a, PageMember b) =>
      a.userId == b.userId &&
      a.role == b.role &&
      a.since == b.since &&
      a.grantedBy == b.grantedBy &&
      a.handle == b.handle &&
      a.displayName == b.displayName;

  void _uncertain(int generation, String target, {bool denied = false}) {
    if (!_current(generation, target)) return;
    _retireProjection();
    setState(() {
      _page = null;
      _members = const [];
      _busy = false;
      _loading = false;
      _error = null;
      _review = !denied;
      _denied = denied;
    });
  }

  Future<void> _run(
    PageProfile page,
    int generation, {
    required String userId,
    required String name,
    required PageMember? previous,
    String? role,
  }) async {
    if (!_selected(page, generation) || _busy || !_eligible(page, userId)) {
      return;
    }
    setState(() => _busy = true);
    try {
      final fresh = await _services.pages.byIdExact(page.id);
      if (!_selected(page, generation)) return;
      if (!fresh.isAdmin) {
        _uncertain(generation, page.id, denied: true);
        return;
      }
      if (fresh.ownerUserId != page.ownerUserId || !_eligible(fresh, userId)) {
        _uncertain(generation, page.id);
        return;
      }
      final roster = await _services.pages.members(page.id);
      if (!_selected(page, generation)) return;
      final current = _find(roster, userId);
      if (previous == null
          ? current != null
          : current == null || !_sameMember(previous, current)) {
        _uncertain(generation, page.id);
        return;
      }
      if (role == null) {
        await _services.pages.revokeRole(page.id, userId);
        if (!mounted || !_selected(page, generation)) return;
        // Exact scoped 204 is the receipt, not absence in the subsequent filtered roster.
        showMessage(context, L10n.of(context).pageRolesRemoved(name));
        await _load();
      } else {
        final updated = await _services.pages.assignRole(
          page.id,
          userId: userId,
          role: role,
        );
        if (!mounted || !_selected(page, generation)) return;
        final receipt = _find(updated, userId)!;
        setState(() {
          _members = updated;
          _busy = false;
        });
        showMessage(
          context,
          L10n.of(context).pageRolesGranted(
            receipt.title,
            pageRoleLabel(L10n.of(context), role),
          ),
        );
      }
    } catch (error) {
      if (!_selected(page, generation)) return;
      _uncertain(
        generation,
        page.id,
        denied: error is ApiException && error.isForbidden,
      );
    }
  }

  Future<void> _add(PageProfile page, int generation) async {
    if (!_selected(page, generation) || _busy) return;
    final l10n = L10n.of(context), signal = _retired;
    final person = await showUserPicker(
      context,
      title: l10n.pageRolesAddTitle,
      excludeUserId: _owner,
      scopeCurrent: () => _selected(page, generation),
      scopeRetired: signal,
    );
    if (person == null ||
        !_selected(page, generation) ||
        !_eligible(page, person.id)) {
      return;
    }
    final previous = _find(_members, person.id);
    if (previous != null) {
      await _manage(page, generation, previous);
      return;
    }
    final role = await _chooseRole(
      page,
      generation,
      current: null,
      name: person.title,
    );
    if (role == null || !_selected(page, generation)) return;
    final ok = await _confirm(
      page,
      generation,
      title: l10n.pageRolesGrantConfirm(
        person.title,
        pageRoleLabel(l10n, role),
      ),
      message: l10n.pageRolesGrantMayChange,
      action: l10n.actionConfirm,
    );
    if (ok && _selected(page, generation)) {
      await _run(
        page,
        generation,
        userId: person.id,
        name: person.title,
        previous: null,
        role: role,
      );
    }
  }

  Future<String?> _chooseRole(
    PageProfile page,
    int generation, {
    required String? current,
    required String name,
  }) {
    final l10n = L10n.of(context), signal = _retired;
    return showModalBottomSheet<String>(
      context: context,
      builder: (context) => ValueListenableBuilder<bool>(
        valueListenable: signal,
        builder: (context, retired, _) =>
            retired || !_selected(page, generation)
            ? SafeArea(
                child: Padding(
                  padding: const EdgeInsets.all(Space.x16),
                  child: Text(l10n.pageRolesAdminOnly),
                ),
              )
            : SafeArea(
                child: RadioGroup<String>(
                  groupValue: current,
                  onChanged: (value) {
                    if (_selected(page, generation)) {
                      Navigator.of(context).pop(value);
                    }
                  },
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Padding(
                        padding: const EdgeInsets.all(Space.x16),
                        child: Text(
                          l10n.pageRolesChooseFor(name),
                          style: Theme.of(context).textTheme.titleMedium,
                        ),
                      ),
                      for (final role in pageRoles)
                        RadioListTile<String>(
                          value: role,
                          title: Text(pageRoleLabel(l10n, role)),
                          subtitle: Text(pageRoleDescription(l10n, role)),
                        ),
                    ],
                  ),
                ),
              ),
      ),
    );
  }

  Future<bool> _confirm(
    PageProfile page,
    int generation, {
    required String title,
    required String message,
    required String action,
  }) async {
    final signal = _retired, l10n = L10n.of(context);
    return await showDialog<bool>(
          context: context,
          builder: (context) => ValueListenableBuilder<bool>(
            valueListenable: signal,
            builder: (context, retired, _) =>
                retired || !_selected(page, generation)
                ? AlertDialog(
                    title: Text(l10n.pageRolesAdminOnly),
                    actions: [
                      TextButton(
                        onPressed: () => Navigator.of(context).pop(false),
                        child: Text(l10n.actionCancel),
                      ),
                    ],
                  )
                : AlertDialog(
                    title: Text(title),
                    content: Text(message),
                    actions: [
                      TextButton(
                        onPressed: () => Navigator.of(context).pop(false),
                        child: Text(l10n.actionCancel),
                      ),
                      TextButton(
                        onPressed: () => Navigator.of(
                          context,
                        ).pop(_selected(page, generation)),
                        child: Text(action),
                      ),
                    ],
                  ),
          ),
        ) ??
        false;
  }

  Future<void> _manage(
    PageProfile page,
    int generation,
    PageMember member,
  ) async {
    if (!_selected(page, generation) ||
        _busy ||
        !_eligible(page, member.userId)) {
      return;
    }
    final l10n = L10n.of(context), signal = _retired;
    final action = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => ValueListenableBuilder<bool>(
        valueListenable: signal,
        builder: (context, retired, _) =>
            retired || !_selected(page, generation)
            ? SafeArea(
                child: Padding(
                  padding: const EdgeInsets.all(Space.x16),
                  child: Text(l10n.pageRolesAdminOnly),
                ),
              )
            : SafeArea(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    ListTile(
                      leading: const Icon(Icons.swap_vert),
                      title: Text(l10n.pageRolesChange),
                      onTap: () => Navigator.of(context).pop('change'),
                    ),
                    ListTile(
                      leading: const Icon(Icons.person_remove_outlined),
                      title: Text(l10n.pageRolesRemove),
                      subtitle: Text(l10n.pageRolesRemoveBody),
                      onTap: () => Navigator.of(context).pop('remove'),
                    ),
                  ],
                ),
              ),
      ),
    );
    if (action == null || !_selected(page, generation)) return;
    if (action == 'change') {
      final role = await _chooseRole(
        page,
        generation,
        current: member.role,
        name: member.title,
      );
      if (role != null && role != member.role && _selected(page, generation)) {
        final ok = await _confirm(
          page,
          generation,
          title: l10n.pageRolesGrantConfirm(
            member.title,
            pageRoleLabel(l10n, role),
          ),
          message: l10n.pageRolesGrantMayChange,
          action: l10n.actionConfirm,
        );
        if (ok && _selected(page, generation)) {
          await _run(
            page,
            generation,
            userId: member.userId,
            name: member.title,
            previous: member,
            role: role,
          );
        }
      }
    } else {
      final ok = await _confirm(
        page,
        generation,
        title: l10n.pageRolesRemoveConfirm(member.title),
        message: l10n.pageRolesRemoveBody,
        action: l10n.actionRemove,
      );
      if (ok && _selected(page, generation)) {
        await _run(
          page,
          generation,
          userId: member.userId,
          name: member.title,
          previous: member,
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context),
        colors = context.colors,
        page = _page,
        generation = _generation;
    final ready = page != null && _selected(page, generation);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.pageRolesTitle)),
      floatingActionButton: ready
          ? FloatingActionButton.extended(
              onPressed: _busy ? null : () => _add(page, generation),
              icon: const Icon(Icons.person_add_alt),
              label: Text(l10n.pageRolesAdd),
            )
          : null,
      body: !_ownsScope || _denied
          ? EmptyStateView(
              title: l10n.pageRolesAdminOnly,
              message: l10n.pageRolesAccessUnavailable,
              icon: Icons.lock_outline,
              action: _ownsScope
                  ? TextButton(onPressed: _load, child: Text(l10n.actionRetry))
                  : null,
            )
          : _loading
          ? const LoadingState()
          : _review
          ? EmptyStateView(
              title: l10n.pageRolesReviewTitle,
              message: l10n.pageRolesReviewBody,
              icon: Icons.info_outline,
              action: TextButton(
                onPressed: _load,
                child: Text(l10n.pageDetailRefresh),
              ),
            )
          : _error != null
          ? ErrorStateView(error: _error!, onRetry: _load)
          : !ready
          ? EmptyStateView(
              title: l10n.pageRolesAdminOnly,
              message: l10n.pageRolesAccessUnavailable,
              icon: Icons.lock_outline,
            )
          : RefreshIndicator(
              onRefresh: _busy ? () async {} : _load,
              child: ListView(
                padding: const EdgeInsets.only(bottom: 96),
                children: [
                  Padding(
                    padding: const EdgeInsets.all(Space.x16),
                    child: Text(
                      l10n.pageRolesIntro,
                      style: TextStyle(color: colors.textMuted, height: 1.4),
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: Space.x16,
                      vertical: Space.x8,
                    ),
                    child: Text(
                      l10n.pageRolesBounded,
                      style: TextStyle(color: colors.textMuted, fontSize: 12),
                    ),
                  ),
                  for (final member in _members)
                    ListTile(
                      minTileHeight: 64,
                      leading: Avatar(label: member.title, seed: member.userId),
                      title: Text(member.title),
                      subtitle: Text(
                        member.userId == _owner
                            ? l10n.pageRolesYou(
                                pageRoleLabel(l10n, member.role),
                              )
                            : member.userId == page.ownerUserId
                            ? l10n.pageRolesOwnerRow
                            : pageRoleLabel(l10n, member.role),
                      ),
                      trailing: IconButton(
                        onPressed: _busy || !_eligible(page, member.userId)
                            ? null
                            : () => _manage(page, generation, member),
                        tooltip: member.userId == _owner
                            ? l10n.pageRolesCannotChangeSelf
                            : member.userId == page.ownerUserId
                            ? l10n.pageRolesCannotChangeOwner
                            : l10n.pageRolesManage(member.title),
                        icon: const Icon(Icons.more_vert),
                      ),
                    ),
                ],
              ),
            ),
    );
  }
}

String pageRoleLabel(L10n l10n, String role) => switch (role) {
  'ADMIN' => l10n.pageRoleAdmin,
  'EDITOR' => l10n.pageRoleEditor,
  'ANALYST' => l10n.pageRoleAnalyst,
  _ => role,
};

String pageRoleDescription(L10n l10n, String role) => switch (role) {
  'ADMIN' => l10n.pageRoleAdminBody,
  'EDITOR' => l10n.pageRoleEditorBody,
  _ => l10n.pageRoleAnalystBody,
};
