import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../services/session_controller.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/community.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// Owner and admin settings for a community: description, visibility, approval, rules.
class CommunitySettingsScreen extends StatefulWidget {
  const CommunitySettingsScreen({super.key, required this.communityId});

  final String communityId;

  @override
  State<CommunitySettingsScreen> createState() =>
      _CommunitySettingsScreenState();
}

class _CommunitySettingsScreenState extends State<CommunitySettingsScreen> {
  Community? _community;
  List<CommunityRule> _rules = const [];
  Object? _error, _rulesError;
  bool _loading = true, _busy = false, _review = false, _retired = false;
  late final Services _services;
  late final String _target;
  late final int _epoch, _session;
  String? _owner;
  int _generation = 0;
  StreamSubscription<void>? _credentials;
  final _retirement = ValueNotifier(false);

  String? get _actor =>
      _services.api.hasSession &&
          _services.session.isValidated &&
          _services.session.status == AuthStatus.signedIn
      ? _services.session.profileCacheOwner
      : null;
  bool get _current =>
      mounted &&
      !_retired &&
      _owner != null &&
      _owner == _actor &&
      _epoch == _services.api.credentialEpoch &&
      _session == _services.api.sessionGeneration &&
      _target == widget.communityId;
  bool _selected(Community row, int generation) =>
      _current &&
      identical(row, _community) &&
      generation == _generation &&
      !_loading &&
      !_review;
  bool _authorised(Community row) =>
      row.id == _target &&
      row.ownerId == _owner &&
      row.isOwner &&
      row.canRead &&
      !row.viewerBanned;
  bool _sameSettings(Community a, Community b) =>
      a.id == b.id &&
      a.ownerId == b.ownerId &&
      a.viewerRole == b.viewerRole &&
      a.description == b.description &&
      a.visibility == b.visibility &&
      a.approvalRequired == b.approvalRequired &&
      a.postApprovalRequired == b.postApprovalRequired &&
      a.memberInviteEnabled == b.memberInviteEnabled;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _target = widget.communityId;
    _owner = _actor;
    _epoch = _services.api.credentialEpoch;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_checkScope);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _checkScope(),
    );
    _load();
  }

  @override
  void didUpdateWidget(CommunitySettingsScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    _checkScope();
  }

  @override
  void dispose() {
    _services.session.removeListener(_checkScope);
    _credentials?.cancel();
    _retirement.dispose();
    super.dispose();
  }

  void _checkScope() {
    if (!_current) _retire();
  }

  void _retire() {
    if (!mounted || _retired) return;
    _retired = true;
    _generation++;
    _community = null;
    _rules = const [];
    _error = null;
    _rulesError = null;
    _loading = false;
    _busy = false;
    _review = false;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _retirement.value = true;
    });
    setState(() {});
  }

  bool _denied(Object e) =>
      e is ApiException && (e.isForbidden || e.isNotFound);

  Widget _scopedDialog(Community row, int generation, Widget child) =>
      ValueListenableBuilder<bool>(
        valueListenable: _retirement,
        builder: (context, retired, _) => retired || !_selected(row, generation)
            ? AlertDialog(
                title: Text(L10n.of(context).communitySettingsUnavailableTitle),
                actions: [
                  TextButton(
                    onPressed: () => Navigator.of(context).pop(),
                    child: Text(L10n.of(context).actionCancel),
                  ),
                ],
              )
            : child,
      );

  Future<void> _load() async {
    if (!_current) {
      _retire();
      return;
    }
    final generation = ++_generation;
    setState(() {
      _loading = true;
      _error = null;
      _rulesError = null;
      _rules = const [];
      _community = null;
    });
    try {
      final community = await _services.communities.byIdExact(_target);
      if (!_current || generation != _generation) return;
      if (!_authorised(community)) {
        _retire();
        return;
      }
      List<CommunityRule> rules = const [];
      Object? rulesError;
      try {
        rules = await _services.communities.rulesExact(_target);
      } catch (error) {
        rulesError = error;
      }
      if (!_current || generation != _generation) return;
      if (rulesError != null && _denied(rulesError)) {
        _retire();
        return;
      }
      setState(() {
        _community = community;
        _rules = rules;
        _rulesError = rulesError;
        _loading = false;
        _review = false;
      });
    } catch (error) {
      if (!_current || generation != _generation) return;
      if (_denied(error)) {
        _retire();
        return;
      }
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  void _requireReview() {
    setState(() {
      _generation++;
      _community = null;
      _rules = const [];
      _rulesError = null;
      _review = true;
      _loading = false;
      _error = null;
    });
  }

  Future<void> _patch(Map<String, Object?> changes) async {
    final baseline = _community, generation = _generation;
    if (baseline == null || !_selected(baseline, generation) || _busy) return;
    setState(() => _busy = true);
    var dispatched = false;
    try {
      final fresh = await _services.communities.byIdExact(_target);
      if (!mounted || !_selected(baseline, generation)) return;
      if (!_authorised(fresh)) {
        _retire();
        return;
      }
      if (!_sameSettings(fresh, baseline)) {
        _requireReview();
        return;
      }
      dispatched = true;
      final updated = await _services.communities.updateSettingsExact(
        fresh,
        _owner!,
        changes,
      );
      if (!mounted || !_selected(baseline, generation)) return;
      setState(() {
        _community = updated;
        _generation++;
      });
    } catch (error) {
      if (!mounted || !_selected(baseline, generation)) return;
      if (_denied(error)) {
        _retire();
        return;
      }
      if (dispatched) {
        _requireReview();
      } else {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (_current) setState(() => _busy = false);
    }
  }

  /// Text controllers outlive the reverse transition, not merely the pop result.
  Future<T?> _showInput<T>(WidgetBuilder builder) async {
    final navigator = Navigator.of(context, rootNavigator: true);
    final route = DialogRoute<T>(
      context: context,
      builder: builder,
      themes: InheritedTheme.capture(from: context, to: navigator.context),
    );
    final result = await navigator.push(route);
    await route.completed;
    return result;
  }

  Future<void> _editDescription() async {
    final baseline = _community, generation = _generation;
    if (baseline == null || !_selected(baseline, generation) || _busy) return;
    final l10n = L10n.of(context);
    final controller = TextEditingController(
      text: _community?.description ?? '',
    );
    final result = await _showInput<String>(
      (context) => _scopedDialog(
        baseline,
        generation,
        AlertDialog(
          scrollable: true,
          title: Text(l10n.communitySettingsDescription),
          content: TextField(
            controller: controller,
            maxLines: 4,
            maxLength: 500,
            autofocus: true,
            textCapitalization: TextCapitalization.sentences,
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: Text(l10n.actionCancel),
            ),
            TextButton(
              onPressed: () =>
                  Navigator.of(context).pop(controller.text.trim()),
              child: Text(l10n.actionSave),
            ),
          ],
        ),
      ),
    );
    controller.dispose();
    if (result == null || !_selected(baseline, generation)) return;
    await _patch({'description': result});
  }

  Future<void> _editRule([CommunityRule? existing]) async {
    final baseline = _community, generation = _generation;
    if (baseline == null ||
        !_selected(baseline, generation) ||
        _busy ||
        _rulesError != null ||
        (existing == null && _rules.length >= 20) ||
        (existing != null && !_rules.contains(existing))) {
      return;
    }
    final l10n = L10n.of(context);
    final currentRules = List<CommunityRule>.of(_rules);
    final title = TextEditingController(text: existing?.title ?? '');
    final detail = TextEditingController(text: existing?.detail ?? '');
    final saved = await _showInput<bool>(
      (context) => _scopedDialog(
        baseline,
        generation,
        AlertDialog(
          scrollable: true,
          title: Text(
            existing == null
                ? l10n.communitySettingsAddRule
                : l10n.communitySettingsEditRule,
          ),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextField(
                controller: title,
                autofocus: true,
                maxLength: 160,
                decoration: InputDecoration(
                  labelText: l10n.communitySettingsRuleLabel,
                  counterText: '',
                ),
              ),
              const SizedBox(height: Space.x12),
              TextField(
                controller: detail,
                maxLines: 3,
                maxLength: 1000,
                decoration: InputDecoration(
                  labelText: l10n.communitySettingsRuleDetailLabel,
                ),
              ),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(false),
              child: Text(l10n.actionCancel),
            ),
            TextButton(
              onPressed: () => Navigator.of(context).pop(true),
              child: Text(
                existing == null ? l10n.communitySettingsAdd : l10n.actionSave,
              ),
            ),
          ],
        ),
      ),
    );
    final ruleTitle = title.text.trim();
    final ruleDetail = detail.text.trim();
    title.dispose();
    detail.dispose();
    if (saved != true ||
        ruleTitle.isEmpty ||
        !_selected(baseline, generation)) {
      return;
    }

    if (_busy) return;
    if (existing != null &&
        existing.title == ruleTitle &&
        (existing.detail ?? '') == ruleDetail) {
      return;
    }
    await _ruleMutation(baseline, generation, currentRules, (fresh) async {
      if (existing == null) {
        await _services.communities.addRuleExact(
          _target,
          fresh,
          title: ruleTitle,
          description: ruleDetail.isEmpty ? null : ruleDetail,
        );
      } else {
        await _services.communities.editRuleExact(
          _target,
          existing,
          title: ruleTitle,
          description: ruleDetail.isEmpty ? null : ruleDetail,
        );
      }
    });
  }

  bool _sameRules(List<CommunityRule> a, List<CommunityRule> b) =>
      a.length == b.length &&
      List.generate(a.length, (i) => i).every(
        (i) =>
            a[i].id == b[i].id &&
            a[i].position == b[i].position &&
            a[i].title == b[i].title &&
            a[i].detail == b[i].detail,
      );

  Future<void> _ruleMutation(
    Community baseline,
    int generation,
    List<CommunityRule> original,
    Future<void> Function(List<CommunityRule>) action,
  ) async {
    if (!_selected(baseline, generation) || _busy) return;
    setState(() => _busy = true);
    var dispatched = false;
    try {
      final fresh = await _services.communities.byIdExact(_target);
      if (!_selected(baseline, generation)) return;
      if (!_authorised(fresh)) {
        _retire();
        return;
      }
      final current = await _services.communities.rulesExact(_target);
      if (!_selected(baseline, generation)) return;
      if (!_sameRules(original, current)) {
        _requireReview();
        return;
      }
      dispatched = true;
      await action(current);
      if (_selected(baseline, generation)) await _load();
    } catch (error) {
      if (!mounted || !_selected(baseline, generation)) return;
      if (_denied(error)) {
        _retire();
        return;
      }
      if (dispatched) {
        _requireReview();
      } else {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (_current) setState(() => _busy = false);
    }
  }

  Future<void> _removeRule(CommunityRule rule) async {
    final baseline = _community, generation = _generation;
    if (baseline == null ||
        !_selected(baseline, generation) ||
        _busy ||
        !_rules.contains(rule) ||
        _rulesError != null) {
      return;
    }
    final currentRules = List<CommunityRule>.of(_rules);
    final l10n = L10n.of(context);
    final ok = await _confirm(
      baseline,
      generation,
      l10n.communitySettingsRemoveRuleTitle,
      l10n.communitySettingsRemoveRuleBody,
      l10n.actionRemove,
    );
    if (ok != true || !_selected(baseline, generation) || _busy) return;
    await _ruleMutation(
      baseline,
      generation,
      currentRules,
      (_) => _services.communities.removeRuleExact(_target, rule.id),
    );
  }

  Future<void> _postAnnouncement() async {
    final baseline = _community, generation = _generation;
    if (baseline == null || !_selected(baseline, generation) || _busy) return;
    final l10n = L10n.of(context);
    final controller = TextEditingController();
    final saved = await _showInput<bool>(
      (context) => _scopedDialog(
        baseline,
        generation,
        AlertDialog(
          scrollable: true,
          title: Text(l10n.communitySettingsNewAnnouncement),
          content: TextField(
            controller: controller,
            maxLines: 4,
            maxLength: 2000,
            autofocus: true,
            textCapitalization: TextCapitalization.sentences,
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(false),
              child: Text(l10n.actionCancel),
            ),
            TextButton(
              onPressed: () => Navigator.of(context).pop(true),
              child: Text(l10n.actionPost),
            ),
          ],
        ),
      ),
    );
    final body = controller.text.trim();
    controller.dispose();
    if (saved != true || body.isEmpty || !_selected(baseline, generation)) {
      return;
    }

    if (_busy) return;
    setState(() => _busy = true);
    var dispatched = false;
    try {
      final fresh = await _services.communities.byIdExact(_target);
      if (!_selected(baseline, generation)) return;
      if (!_authorised(fresh)) {
        _retire();
        return;
      }
      dispatched = true;
      await _services.communities.postAnnouncementExact(_target, _owner!, body);
      if (mounted && _selected(baseline, generation)) {
        showMessage(context, l10n.communitySettingsAnnouncementPosted);
      }
    } catch (error) {
      if (!mounted || !_selected(baseline, generation)) return;
      if (_denied(error)) {
        _retire();
        return;
      }
      if (dispatched) {
        _requireReview();
      } else {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (_current) setState(() => _busy = false);
    }
  }

  Future<bool?> _confirm(
    Community row,
    int generation,
    String title,
    String message,
    String label,
  ) => showDialog<bool>(
    context: context,
    builder: (context) => _scopedDialog(
      row,
      generation,
      AlertDialog(
        title: Text(title),
        content: Text(message),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: Text(L10n.of(context).actionCancel),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(true),
            child: Text(label),
          ),
        ],
      ),
    ),
  );

  Future<void> _delete() async {
    final baseline = _community, generation = _generation;
    if (baseline == null || !_selected(baseline, generation) || _busy) return;
    final l10n = L10n.of(context);
    final ok = await _confirm(
      baseline,
      generation,
      l10n.communitySettingsDeleteTitle,
      l10n.communitySettingsDeleteBody,
      l10n.actionDelete,
    );
    if (ok != true || !_selected(baseline, generation) || _busy) return;
    setState(() => _busy = true);
    var dispatched = false;
    try {
      final fresh = await _services.communities.byIdExact(_target);
      if (!mounted || !_selected(baseline, generation)) return;
      if (!_authorised(fresh)) {
        _retire();
        return;
      }
      if (!_sameSettings(fresh, baseline)) {
        _requireReview();
        return;
      }
      dispatched = true;
      await _services.communities.deleteSettingsExact(_target);
      if (!mounted || !_selected(baseline, generation)) return;
      _retire();
      context.go('/communities');
      showMessage(context, l10n.communitySettingsDeleted);
    } catch (error) {
      if (!mounted || !_selected(baseline, generation)) return;
      if (_denied(error)) {
        _retire();
        return;
      }
      if (dispatched) {
        _requireReview();
      } else {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (_current) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final community = _community;
    final address = community == null ? '' : 'nexora.app/c/${community.slug}';

    return Scaffold(
      appBar: AppBar(title: Text(l10n.communitySettingsTitle)),
      body: _retired
          ? EmptyStateView(
              title: l10n.communitySettingsUnavailableTitle,
              message: l10n.communitySettingsUnavailableBody,
            )
          : _review
          ? EmptyStateView(
              title: l10n.communitySettingsReviewTitle,
              message: l10n.communitySettingsReviewBody,
              action: OutlinedButton(
                onPressed: _load,
                child: Text(l10n.actionRetry),
              ),
            )
          : _loading
          ? const LoadingState()
          : _error != null
          ? ErrorStateView(error: _error!, onRetry: _load)
          : community == null
          ? EmptyStateView(
              title: l10n.communitySettingsUnavailableTitle,
              message: l10n.communitySettingsUnavailableBody,
            )
          : ListView(
              children: [
                _OwnerSettingsSection(
                  title: l10n.communitySettingsAbout,
                  children: [
                    ListTile(
                      title: Text(l10n.communitySettingsName),
                      subtitle: Text(
                        community.name,
                        style: TextStyle(color: colors.textMuted, fontSize: 12),
                      ),
                    ),
                    ListTile(
                      title: Text(l10n.communitySettingsAddress),
                      subtitle: Text(
                        address,
                        style: TextStyle(color: colors.textMuted, fontSize: 12),
                      ),
                    ),
                    ListTile(
                      onTap: _busy ? null : _editDescription,
                      title: Text(l10n.communitySettingsDescription),
                      subtitle: Text(
                        community.description?.isNotEmpty == true
                            ? community.description!
                            : l10n.communitySettingsNotSet,
                        style: TextStyle(color: colors.textMuted, fontSize: 12),
                      ),
                      trailing: const Icon(Icons.edit_outlined, size: 18),
                    ),
                  ],
                ),
                _OwnerSettingsSection(
                  title: l10n.communitySettingsVisibility,
                  footnote: l10n.communitySettingsVisibilityFootnote,
                  children: [
                    RadioGroup<String>(
                      groupValue: community.visibility,
                      onChanged: (value) {
                        if (_busy || value == null) return;
                        _patch({'visibility': value});
                      },
                      child: Column(
                        children: [
                          for (final option in const [
                            'PUBLIC',
                            'RESTRICTED',
                            'PRIVATE',
                          ])
                            RadioListTile<String>(
                              value: option,
                              title: Text(switch (option) {
                                'PUBLIC' =>
                                  l10n.communitySettingsVisibilityPublic,
                                'RESTRICTED' =>
                                  l10n.communitySettingsVisibilityRestricted,
                                _ => l10n.communitySettingsVisibilityPrivate,
                              }),
                            ),
                        ],
                      ),
                    ),
                  ],
                ),
                _OwnerSettingsSection(
                  title: l10n.communitySettingsJoiningPosting,
                  children: [
                    SwitchListTile(
                      value: community.approvalRequired,
                      onChanged: _busy || community.visibility == 'PRIVATE'
                          ? null
                          : (value) => _patch({'approvalRequired': value}),
                      title: Text(l10n.communitySettingsReviewJoins),
                    ),
                    SwitchListTile(
                      value: community.postApprovalRequired,
                      onChanged: _busy
                          ? null
                          : (value) => _patch({'postApprovalRequired': value}),
                      title: Text(l10n.communitySettingsReviewPosts),
                    ),
                    SwitchListTile(
                      value: community.memberInviteEnabled,
                      onChanged: _busy
                          ? null
                          : (value) => _patch({'memberInviteEnabled': value}),
                      title: Text(l10n.communitySettingsMemberInvites),
                    ),
                  ],
                ),
                _OwnerSettingsSection(
                  title: l10n.communitiesRules,
                  children: [
                    if (_rulesError != null)
                      ListTile(
                        title: Text(l10n.communitySettingsRulesUnavailable),
                        trailing: TextButton(
                          onPressed: _busy ? null : _load,
                          child: Text(l10n.actionRetry),
                        ),
                      ),
                    for (final rule in _rules)
                      ListTile(
                        leading: Text(
                          '${rule.position}',
                          style: TextStyle(color: colors.textSubtle),
                        ),
                        title: Text(
                          rule.title,
                          style: const TextStyle(fontSize: 14),
                        ),
                        subtitle: rule.detail == null || rule.detail!.isEmpty
                            ? null
                            : Text(
                                rule.detail!,
                                style: TextStyle(
                                  color: colors.textMuted,
                                  fontSize: 12,
                                ),
                              ),
                        onTap: _busy ? null : () => _editRule(rule),
                        trailing: IconButton(
                          onPressed: _busy ? null : () => _removeRule(rule),
                          icon: const Icon(Icons.delete_outline),
                          iconSize: 18,
                          color: colors.danger,
                          tooltip: l10n.actionRemove,
                        ),
                      ),
                    ListTile(
                      onTap: _busy || _rulesError != null || _rules.length >= 20
                          ? null
                          : () => _editRule(),
                      leading: Icon(Icons.add, color: colors.accent),
                      title: Text(
                        l10n.communitySettingsAddRule,
                        style: TextStyle(color: colors.accent),
                      ),
                    ),
                  ],
                ),
                _OwnerSettingsSection(
                  children: [
                    ListTile(
                      onTap: _busy ? null : _postAnnouncement,
                      leading: const Icon(Icons.campaign_outlined),
                      title: Text(l10n.communitySettingsPostAnnouncement),
                    ),
                    ListTile(
                      onTap: () =>
                          context.push('/c/${widget.communityId}/members'),
                      leading: const Icon(Icons.people_outline),
                      title: Text(l10n.communitySettingsManageMembers),
                      trailing: const Icon(Icons.chevron_right),
                    ),
                  ],
                ),
                if (community.isOwner)
                  _OwnerSettingsSection(
                    children: [
                      ListTile(
                        onTap: _busy ? null : _delete,
                        leading: Icon(
                          Icons.delete_forever_outlined,
                          color: colors.danger,
                        ),
                        title: Text(
                          l10n.communitySettingsDeleteCommunity,
                          style: TextStyle(color: colors.danger),
                        ),
                      ),
                    ],
                  ),
                const SizedBox(height: Space.x32),
              ],
            ),
    );
  }
}

// Keep the existing section treatment while painting ink on top of the card.
class _OwnerSettingsSection extends StatelessWidget {
  const _OwnerSettingsSection({
    this.title,
    this.footnote,
    required this.children,
  });
  final String? title, footnote;
  final List<Widget> children;
  @override
  Widget build(BuildContext context) => SettingsSection(
    title: title,
    footnote: footnote,
    children: [
      for (final child in children)
        Material(type: MaterialType.transparency, child: child),
    ],
  );
}
