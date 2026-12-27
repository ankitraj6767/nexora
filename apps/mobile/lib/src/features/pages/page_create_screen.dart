import 'dart:async';
import 'dart:math';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../services/page_service.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// Creates a page.
///
/// Created as a **draft**, and the screen says so: a draft answers `404` to anybody without a role on it, so
/// an unlaunched brand is indistinguishable from an unclaimed slug. That is deliberate, and it means the page
/// is safe to set up before announcing it.
class PageCreateScreen extends StatefulWidget {
  const PageCreateScreen({super.key});

  @override
  State<PageCreateScreen> createState() => _PageCreateScreenState();
}

class _PageCreateScreenState extends State<PageCreateScreen> {
  final _formKey = GlobalKey<FormState>();
  final _scroll = ScrollController();
  final _name = TextEditingController();
  final _slug = TextEditingController();
  final _description = TextEditingController();

  String? _category;

  /// Sent to the server verbatim as the category value; only the displayed label is localised.
  static const _categories = [
    'Business',
    'Creator',
    'Public figure',
    'Organisation',
    'Brand',
    'Community group',
    'Other',
  ];

  static String _categoryLabel(L10n l10n, String category) =>
      switch (category) {
        'Business' => l10n.pageCreateCategoryBusiness,
        'Creator' => l10n.pageCreateCategoryCreator,
        'Public figure' => l10n.pageCreateCategoryPublicFigure,
        'Organisation' => l10n.pageCreateCategoryOrganisation,
        'Brand' => l10n.pageCreateCategoryBrand,
        'Community group' => l10n.pageCreateCategoryCommunityGroup,
        'Other' => l10n.pageCreateCategoryOther,
        _ => category,
      };
  bool _saving = false;
  bool _slugEdited = false;
  bool _loadingReview = true,
      _reviewOnly = false,
      _retired = false,
      _reviewUnavailable = false,
      _checking = false;
  String? _attemptId;
  late final Services _services;
  late final int _epoch, _session;
  String? _owner;
  StreamSubscription<void>? _credentials;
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
      _actor == _owner &&
      _services.api.credentialEpoch == _epoch &&
      _services.api.sessionGeneration == _session;
  bool get _disabled =>
      _saving ||
      _loadingReview ||
      _reviewOnly ||
      _retired ||
      _reviewUnavailable ||
      _checking;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _actor;
    _epoch = _services.api.credentialEpoch;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_checkScope);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _checkScope(),
    );
    // The slug follows the name until the user touches it, then stops — a slug that keeps rewriting itself
    // after being deliberately set is the more annoying failure of the two.
    _name.addListener(() {
      if (_slugEdited) return;
      _slug.text = _slugify(_name.text);
    });
    _loadReview();
  }

  void _checkScope() {
    if (_current || !mounted || _retired) return;
    setState(() {
      _retired = true;
      _saving = false;
      _checking = false;
      _attemptId = null;
      _slugEdited = true;
      _name.clear();
      _slug.clear();
      _description.clear();
      _category = null;
    });
  }

  void _showReviewAtTop() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_current && _scroll.hasClients) _scroll.jumpTo(0);
    });
  }

  Future<void> _loadReview() async {
    if (!_current) {
      _checkScope();
      return;
    }
    setState(() {
      _loadingReview = true;
      _reviewUnavailable = false;
    });
    try {
      final record = await _services.store.readPageCreateReview(_owner!);
      if (!_current) return;
      if (record != null) {
        final payload = record['payload'] as Map<String, dynamic>;
        if (!PageService.validPageCreateDraft(payload) ||
            !_categories.contains(payload['category'])) {
          throw const FormatException('Unconfirmed draft');
        }
        _slugEdited = true;
        _name.text = payload['name'] as String;
        _slug.text = payload['slug'] as String;
        _description.text = payload['description'] as String? ?? '';
        _category = payload['category'] as String;
        _attemptId = record['attemptId'] as String;
      }
      setState(() {
        _reviewOnly = record != null;
        _loadingReview = false;
      });
      if (record != null) _showReviewAtTop();
    } catch (_) {
      if (_current) {
        setState(() {
          _reviewUnavailable = true;
          _loadingReview = false;
        });
        _showReviewAtTop();
      }
    }
  }

  @override
  void dispose() {
    _services.session.removeListener(_checkScope);
    _credentials?.cancel();
    _scroll.dispose();
    _name.dispose();
    _slug.dispose();
    _description.dispose();
    super.dispose();
  }

  static String _slugify(String value) => value
      .toLowerCase()
      .replaceAll(RegExp(r'[^a-z0-9\s-]'), '')
      .trim()
      .replaceAll(RegExp(r'[\s_]+'), '-')
      .replaceAll(RegExp('-+'), '-');

  Future<void> _submit() async {
    if (!_current ||
        _disabled ||
        !(_formKey.currentState?.validate() ?? false)) {
      return;
    }
    final l = L10n.of(context),
        owner = _owner!,
        storageGeneration = _services.store.privatePageGeneration;
    final payload = Map<String, Object?>.unmodifiable({
      'name': _name.text.trim(),
      'slug': _slug.text.trim().toLowerCase(),
      if (_description.text.trim().isNotEmpty)
        'description': _description.text.trim(),
      'category': _category,
    });
    if (!PageService.validPageCreateDraft(payload)) {
      showMessage(context, l.pageCreateDraftInvalid, isError: true);
      return;
    }
    final attempt =
        'page-${DateTime.now().microsecondsSinceEpoch.toRadixString(36)}-${Random.secure().nextInt(1 << 32).toRadixString(36)}-${Random.secure().nextInt(1 << 32).toRadixString(36)}';
    setState(() => _saving = true);
    bool reserved;
    try {
      reserved = await _services.store.reservePageCreateReview(
        attempt,
        payload,
        viewerId: owner,
        generation: storageGeneration,
      );
    } catch (_) {
      if (mounted && _current) {
        setState(() => _saving = false);
        showMessage(context, l.pageCreateDraftUnavailable, isError: true);
      }
      return;
    }
    if (!_current) {
      if (reserved) {
        await _services.store
            .clearPageCreateReview(
              attempt,
              viewerId: owner,
              generation: storageGeneration,
            )
            .catchError((_) => false);
      }
      return;
    }
    if (!reserved) {
      setState(() => _saving = false);
      await _loadReview();
      if (mounted && _current && !_reviewOnly && !_reviewUnavailable) {
        showMessage(context, l.pageCreateDraftUnavailable, isError: true);
      }
      return;
    }
    _attemptId = attempt;
    try {
      final page = await _services.pages.createExact(owner, payload);
      if (!mounted || !_current) return;
      unawaited(
        _services.store
            .clearPageCreateReview(
              attempt,
              viewerId: owner,
              generation: storageGeneration,
            )
            .then<void>((_) {})
            .catchError((_) {}),
      );
      showMessage(context, l.pageCreateCreated);
      context.pushReplacement('/pages/${page.id}');
    } catch (_) {
      if (_current) {
        setState(() {
          _saving = false;
          _reviewOnly = true;
        });
        _showReviewAtTop();
      }
    }
  }

  Future<void> _reviewCurrent() async {
    if (!_current || !_reviewOnly || _checking || _saving) return;
    final l = L10n.of(context), slug = _slug.text.trim().toLowerCase();
    setState(() => _checking = true);
    try {
      final page = await _services.pages.reviewCreatedSlug(_owner!, slug);
      if (!mounted || !_current) return;
      showMessage(context, l.pageCreateCurrentFound);
      // This is a current owned page, not proof the attempted create committed.
      context.push('/pages/${page.id}');
    } catch (_) {
      if (mounted && _current) {
        showMessage(context, l.pageCreateCurrentUnknown, isError: true);
      }
    } finally {
      if (_current) setState(() => _checking = false);
    }
  }

  Future<void> _discardReview() async {
    if (!_current ||
        !_reviewOnly ||
        _checking ||
        _saving ||
        _attemptId == null) {
      return;
    }
    final l = L10n.of(context),
        attempt = _attemptId!,
        owner = _owner!,
        generation = _services.store.privatePageGeneration;
    final ok = await confirmDestructive(
      context,
      title: l.pageCreateDiscardReview,
      message: l.pageCreateDiscardReviewBody,
      confirmLabel: l.pageCreateDiscardReview,
    );
    if (!ok || !_current) return;
    setState(() => _checking = true);
    var cleared = false;
    try {
      cleared = await _services.store.clearPageCreateReview(
        attempt,
        viewerId: owner,
        generation: generation,
      );
    } catch (_) {}
    if (!mounted || !_current) return;
    setState(() => _checking = false);
    if (!cleared) {
      showMessage(context, l.pageCreateDraftUnavailable, isError: true);
      return;
    }
    // Preserve the current draft for deliberate revision, not automatic replay.
    setState(() {
      _attemptId = null;
      _reviewOnly = false;
    });
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    if (_retired) {
      return Scaffold(
        appBar: AppBar(title: Text(l10n.pagesCreate)),
        body: EmptyStateView(
          title: l10n.communitySettingsUnavailableTitle,
          message: l10n.pageCreateDraftUnavailable,
        ),
      );
    }
    if (_loadingReview) {
      return Scaffold(
        appBar: AppBar(title: Text(l10n.pagesCreate)),
        body: const LoadingState(),
      );
    }
    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.pagesCreate),
        actions: [
          Padding(
            padding: const EdgeInsets.all(Space.x8),
            child: FilledButton(
              onPressed: _disabled ? null : _submit,
              style: FilledButton.styleFrom(minimumSize: const Size(64, 36)),
              child: _saving
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: Colors.white,
                      ),
                    )
                  : Text(l10n.communityCreateSubmit),
            ),
          ),
        ],
      ),
      body: Form(
        key: _formKey,
        child: ListView(
          controller: _scroll,
          padding: const EdgeInsets.all(Space.x16),
          children: [
            if (_reviewUnavailable) ...[
              Text(l10n.pageCreateDraftUnavailable),
              TextButton(onPressed: _loadReview, child: Text(l10n.actionRetry)),
            ],
            if (_reviewOnly) ...[
              Text(l10n.pageCreateReviewRequired),
              Wrap(
                children: [
                  TextButton(
                    onPressed: _checking ? null : _reviewCurrent,
                    child: Text(l10n.pageCreateReviewServer),
                  ),
                  TextButton(
                    onPressed: _checking ? null : _discardReview,
                    child: Text(l10n.pageCreateDiscardReview),
                  ),
                ],
              ),
              const SizedBox(height: Space.x12),
            ],
            TextFormField(
              controller: _name,
              maxLength: 120,
              enabled: !_disabled,
              textCapitalization: TextCapitalization.words,
              decoration: InputDecoration(
                labelText: l10n.pageCreateNameLabel,
                counterText: '',
              ),
              validator: (value) => (value?.trim().isEmpty ?? true)
                  ? l10n.pageCreateNameRequired
                  : null,
            ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _slug,
              maxLength: 60,
              enabled: !_disabled,
              onChanged: (_) => _slugEdited = true,
              decoration: InputDecoration(
                labelText: l10n.communitySettingsAddress,
                prefixText: 'nexora.app/pages/',
                counterText: '',
              ),
              validator: (value) {
                final text = value?.trim() ?? '';
                if (text.isEmpty) return l10n.communityCreateAddressRequired;
                if (!RegExp(
                  r'^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$',
                ).hasMatch(text.toLowerCase())) {
                  return l10n.communityCreateAddressInvalid;
                }
                return null;
              },
            ),
            const SizedBox(height: Space.x16),
            DropdownButtonFormField<String>(
              initialValue: _category,
              decoration: InputDecoration(
                labelText: l10n.pageCreateCategoryLabel,
              ),
              items: [
                for (final category in _categories)
                  DropdownMenuItem(
                    value: category,
                    child: Text(_categoryLabel(l10n, category)),
                  ),
              ],
              onChanged: _disabled
                  ? null
                  : (value) => setState(() => _category = value),
              validator: (value) =>
                  value == null ? l10n.pageCreateCategoryRequired : null,
            ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _description,
              maxLines: 4,
              maxLength: 2000,
              enabled: !_disabled,
              textCapitalization: TextCapitalization.sentences,
              decoration: InputDecoration(
                labelText: l10n.pageCreateDescriptionLabel,
                alignLabelWithHint: true,
              ),
            ),
            const SizedBox(height: Space.x24),
            Container(
              padding: const EdgeInsets.all(Space.x12),
              decoration: BoxDecoration(
                color: colors.surfaceSunken,
                borderRadius: BorderRadius.circular(Radii.md),
              ),
              child: Row(
                children: [
                  Icon(Icons.info_outline, size: 16, color: colors.textMuted),
                  const SizedBox(width: Space.x8),
                  Expanded(
                    child: Text(
                      l10n.pageCreateDraftNote,
                      style: TextStyle(
                        color: colors.textMuted,
                        fontSize: 12,
                        height: 1.4,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
