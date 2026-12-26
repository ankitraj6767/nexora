import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';

import '../../core/system_share.dart';
import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/page_profile.dart';
import '../../models/post.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/external_links.dart';
import '../../util/format.dart';
import '../../util/page_contact_rules.dart';
import '../../widgets/states.dart';
import '../home/post_card.dart';
import 'page_contact_editor.dart';

/// A page, with its own post timeline.
///
/// The timeline is a separate read from the page itself and is allowed to fail on its own: a page's contact
/// details and follow button must not disappear because its posts did not load. The current legacy timeline
/// is a bounded visible window with no returned continuation; neither an empty nor a short response proves
/// that the page has never published.
class PageDetailScreen extends StatefulWidget {
  const PageDetailScreen({super.key, required this.pageId});

  final String pageId;

  @override
  State<PageDetailScreen> createState() => _PageDetailScreenState();
}

class _PageDetailScreenState extends State<PageDetailScreen> {
  PageProfile? _page;
  Object? _error, _postsError, _postsAppendError;
  bool _loading = true, _busy = false, _review = false, _externalBusy = false;
  List<Post> _posts = const [];
  bool _postsLoading = true, _postsAppending = false;
  String? _postsCursor;
  final Set<String> _postsSeenCursors = {};
  int _postsRead = 0;
  List<PageVerificationRequest> _verification = const [];
  bool _verificationLoading = false, _verificationReview = false;
  Object? _verificationError;
  int _verificationRead = 0;
  late final Services _services;
  String? _owner;
  late String _target;
  late int _epoch, _session;
  int _generation = 0;
  bool _visible = true, _deferred = false;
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
  bool _current(int generation, String id) =>
      _ownsScope && generation == _generation && id == _target;
  bool _selected(PageProfile page, int generation) =>
      _current(generation, page.id) &&
      identical(page, _page) &&
      !_loading &&
      !_review;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _actor;
    _epoch = _services.api.credentialEpoch;
    _session = _services.api.sessionGeneration;
    _target = widget.pageId;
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
  void didUpdateWidget(PageDetailScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.pageId != widget.pageId) _sync();
  }

  void _retireProjection() {
    _generation++;
    _postsRead++;
    _verificationRead++;
    final old = _retired;
    _oldSignals.add(old);
    _retired = ValueNotifier(false);
    if (SchedulerBinding.instance.schedulerPhase ==
        SchedulerPhase.persistentCallbacks) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _oldSignals.contains(old)) old.value = true;
      });
    } else {
      old.value = true;
    }
  }

  void _clearSections() {
    _posts = const [];
    _postsError = null;
    _postsLoading = true;
    _postsAppending = false;
    _postsAppendError = null;
    _postsCursor = null;
    _postsSeenCursors.clear();
    _verification = const [];
    _verificationLoading = false;
    _verificationError = null;
    _verificationReview = false;
    _externalBusy = false;
  }

  void _sync() {
    if (!mounted) return;
    final owner = _actor,
        epoch = _services.api.credentialEpoch,
        session = _services.api.sessionGeneration,
        id = widget.pageId;
    if (owner == _owner &&
        epoch == _epoch &&
        session == _session &&
        id == _target) {
      return;
    }
    _retireProjection();
    setState(() {
      _owner = owner;
      _epoch = epoch;
      _session = session;
      _target = id;
      _page = null;
      _error = null;
      _loading = false;
      _busy = false;
      _review = false;
      _clearSections();
      _deferred = owner != null && !_visible;
    });
    if (owner != null && _visible) _load();
  }

  @override
  void dispose() {
    _services.session.removeListener(_sync);
    _credentials?.cancel();
    _generation++;
    _owner = null;
    final signals = [_retired, ..._oldSignals];
    _oldSignals.clear();
    void retireAndDispose() {
      for (final signal in signals) {
        signal.value = true;
        signal.dispose();
      }
    }

    if (SchedulerBinding.instance.schedulerPhase ==
        SchedulerPhase.persistentCallbacks) {
      WidgetsBinding.instance.addPostFrameCallback((_) => retireAndDispose());
    } else {
      retireAndDispose();
    }
    super.dispose();
  }

  Future<void> _load() async {
    if (!_ownsScope) return;
    _retireProjection();
    final generation = _generation, id = _target;
    setState(() {
      _deferred = false;
      _page = null;
      _loading = true;
      _error = null;
      _review = false;
      _busy = false;
      _clearSections();
    });
    try {
      final page = await _services.pages.byIdExact(id);
      if (!_current(generation, id)) return;
      _adopt(page, generation);
    } catch (error) {
      if (!_current(generation, id)) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  void _adopt(PageProfile page, int generation) {
    if (!_current(generation, page.id)) return;
    setState(() {
      _page = page;
      _loading = false;
      _error = null;
      _busy = false;
      _review = false;
      _clearSections();
      _postsLoading = page.isPublished;
      _verificationLoading = page.isPublished && page.canEdit && !page.verified;
    });
    if (page.isPublished) unawaited(_loadPosts(page, generation));
    if (page.isPublished && page.canEdit && !page.verified) {
      unawaited(_loadVerification(page, generation));
    }
  }

  Future<void> _loadPosts(
    PageProfile page,
    int generation, {
    bool append = false,
  }) async {
    if (!_selected(page, generation) ||
        !page.isPublished ||
        _busy ||
        _postsAppending) {
      return;
    }
    final cursor = append ? _postsCursor : null;
    if (append && (cursor == null || _postsLoading)) return;
    final read = ++_postsRead;
    bool current() => _selected(page, generation) && read == _postsRead;
    setState(() {
      if (append) {
        _postsAppending = true;
        _postsAppendError = null;
      } else {
        _posts = const [];
        _postsLoading = true;
        _postsError = null;
        _postsAppendError = null;
        _postsCursor = null;
        _postsSeenCursors.clear();
      }
    });
    try {
      final result = await _services.posts.byPagePaged(page.id, cursor: cursor);
      if (!current()) return;
      final next = result.nextCursor;
      if (next != null && _postsSeenCursors.contains(next)) {
        throw const FormatException('Repeated page timeline continuation');
      }
      final existing = _posts.map((row) => row.id).toSet();
      if (append && result.items.any((row) => existing.contains(row.id))) {
        throw const FormatException('Repeated page timeline entry');
      }
      setState(() {
        _posts = append ? [..._posts, ...result.items] : result.items;
        _postsCursor = next;
        if (next != null) _postsSeenCursors.add(next);
        _postsLoading = false;
        _postsAppending = false;
      });
    } catch (error) {
      if (!current()) return;
      // Formerly published/visible scope may have changed. Do not show earlier pages
      // or probe the legacy timeline when this exact current endpoint denies access.
      if (error is ApiException && (error.isForbidden || error.isNotFound)) {
        _retireProjection();
        setState(() {
          _page = null;
          _busy = false;
          _loading = false;
          _review = false;
          _clearSections();
          _error = const FormatException('Unconfirmed page visibility');
        });
        return;
      }
      setState(() {
        if (append) {
          _postsAppendError = error;
          _postsAppending = false;
        } else {
          _postsError = error;
          _postsLoading = false;
        }
      });
    }
  }

  Future<void> _loadVerification(PageProfile page, int generation) async {
    if (!_selected(page, generation) ||
        !page.canEdit ||
        !page.isPublished ||
        page.verified ||
        _busy) {
      return;
    }
    final read = ++_verificationRead;
    bool current() => _selected(page, generation) && read == _verificationRead;
    setState(() {
      _verificationLoading = true;
      _verificationError = null;
    });
    try {
      final history = await _services.pages.verificationHistory(page.id);
      if (!current()) return;
      setState(() {
        _verification = history;
        _verificationLoading = false;
        _verificationReview = false;
      });
    } catch (error) {
      if (!current()) return;
      setState(() {
        _verificationError = error;
        _verificationLoading = false;
      });
    }
  }

  int _beginChange() {
    _retireProjection();
    setState(() {
      _busy = true;
      _clearSections();
    });
    return _generation;
  }

  void _unknown(int generation, String pageId) {
    if (!_current(generation, pageId)) return;
    _retireProjection();
    setState(() {
      _page = null;
      _busy = false;
      _loading = false;
      _review = true;
      _error = null;
      _clearSections();
    });
  }

  Future<void> _composeAsPage(PageProfile page, int generation) async {
    if (!_selected(page, generation) || !page.canPublish || _busy) return;
    final owner = _owner, session = _session;
    await context.push(
      '/compose?pageId=${Uri.encodeComponent(page.id)}',
      extra: <String, dynamic>{
        'authorPageId': page.id,
        'authorPageName': page.name,
      },
    );
    if (_ownsScope &&
        owner == _owner &&
        session == _session &&
        page.id == _target) {
      await _load();
    }
  }

  Future<void> _toggleFollow(PageProfile page, int generation) async {
    if (!_selected(page, generation) || _busy || !page.isPublished) return;
    final attempt = _beginChange();
    try {
      final receipt = page.viewerFollows
          ? await _services.pages.unfollow(page.id)
          : await _services.pages.follow(page.id);
      if (!_current(attempt, page.id)) return;
      _adopt(receipt, attempt);
    } catch (_) {
      _unknown(attempt, page.id);
    }
  }

  Future<void> _publish(PageProfile page, int generation) async {
    if (!_selected(page, generation) ||
        _busy ||
        !page.canEdit ||
        page.isPublished) {
      return;
    }
    final attempt = _beginChange();
    try {
      final receipt = await _services.pages.setState(page.id, 'PUBLISHED');
      if (!mounted || !_current(attempt, page.id)) return;
      _adopt(receipt, attempt);
      // The exact state receipt is authority even if the separate posts read fails.
      showMessage(context, L10n.of(context).pageDetailPublished);
    } catch (_) {
      _unknown(attempt, page.id);
    }
  }

  bool get _verificationPending => _verification.any((row) => row.isPending);
  bool get _canRequestVerification =>
      !_busy &&
      !_verificationLoading &&
      !_verificationPending &&
      _verificationError == null &&
      !_verificationReview;

  Future<void> _requestVerification(PageProfile page, int generation) async {
    if (!_selected(page, generation) ||
        !page.canEdit ||
        !page.isPublished ||
        page.verified ||
        !_canRequestVerification) {
      return;
    }
    final signal = _retired;
    final evidence = await showDialog<List<String>>(
      context: context,
      builder: (context) => ValueListenableBuilder<bool>(
        valueListenable: signal,
        builder: (context, retired, _) {
          if (retired || !_selected(page, generation)) {
            return AlertDialog(
              title: Text(L10n.of(context).pageDetailUnavailableTitle),
              actions: [
                TextButton(
                  onPressed: () => Navigator.of(context).pop(),
                  child: Text(L10n.of(context).actionCancel),
                ),
              ],
            );
          }
          return const _VerificationEvidenceDialog();
        },
      ),
    );
    if (evidence == null ||
        !_selected(page, generation) ||
        !_canRequestVerification) {
      return;
    }
    final owner = _owner!;
    setState(() => _busy = true);
    try {
      final receipt = await _services.pages.requestVerification(
        page.id,
        owner: owner,
        evidence: evidence,
      );
      if (!mounted || !_selected(page, generation)) return;
      setState(() {
        _verification = [
          receipt,
          ..._verification.where((row) => row.id != receipt.id),
        ];
        _busy = false;
        _verificationReview = false;
        _verificationError = null;
      });
      showMessage(context, L10n.of(context).pageDetailVerificationSent);
    } catch (_) {
      if (_selected(page, generation)) {
        setState(() {
          _busy = false;
          _verificationReview = true;
        });
      }
    }
  }

  Future<void> _editContact(PageProfile page, int generation) async {
    if (!_selected(page, generation) || _busy || !page.canEdit) return;
    final owner = _owner, session = _session, signal = _retired;
    await showPageContactEditor(
      context,
      page,
      scopeCurrent: () => _selected(page, generation),
      scopeRetired: signal,
    );
    if (_ownsScope &&
        owner == _owner &&
        session == _session &&
        page.id == _target &&
        generation == _generation) {
      await _load();
    }
  }

  /// Explicit external actions re-read current page identity and standing.
  /// A changed value is never copied/opened/shared under an old label.
  Future<PageProfile?> _freshExternal(PageProfile page, int generation) async {
    if (!_selected(page, generation) || _busy) return null;
    try {
      final fresh = await _services.pages.byIdExact(page.id);
      if (!_selected(page, generation) || _busy) return null;
      if (fresh.state != page.state || fresh.viewerRole != page.viewerRole) {
        _retireProjection();
        _adopt(fresh, _generation);
        if (mounted) {
          showMessage(context, L10n.of(context).pageDetailContactChanged);
        }
        return null;
      }
      return fresh;
    } catch (_) {
      if (_selected(page, generation)) _unknown(generation, page.id);
      return null;
    }
  }

  void _changedExternal(PageProfile fresh, int generation) {
    if (!_current(generation, fresh.id)) return;
    _retireProjection();
    _adopt(fresh, _generation);
    if (mounted) {
      showMessage(context, L10n.of(context).pageDetailContactChanged);
    }
  }

  String? _contactValue(PageProfile page, String field) => switch (field) {
    'phone' => page.contactPhone?.trim(),
    'email' => page.contactEmail?.trim(),
    'address' => page.contactAddress?.trim(),
    _ => page.websiteUrl?.trim(),
  };

  Future<void> _contactAction(
    PageProfile page,
    int generation,
    String field,
    String shown, {
    Uri? open,
  }) async {
    if (!_selected(page, generation) || _busy || _externalBusy) return;
    setState(() => _externalBusy = true);
    try {
      final fresh = await _freshExternal(page, generation);
      if (!mounted || fresh == null || !_selected(page, generation)) return;
      if (_contactValue(fresh, field) != shown) {
        _changedExternal(fresh, generation);
        return;
      }
      final l10n = L10n.of(context);
      if (open != null) {
        final opened = await ExternalLinks.open(open);
        if (mounted && _selected(page, generation) && !opened) {
          showMessage(context, l10n.externalLinkFailed, isError: true);
        }
      } else {
        await Clipboard.setData(ClipboardData(text: shown));
        if (mounted && _selected(page, generation)) {
          showMessage(context, l10n.pageDetailCopied);
        }
      }
    } catch (_) {
      if (mounted && _selected(page, generation)) {
        showMessage(context, L10n.of(context).stateErrorGeneric, isError: true);
      }
    } finally {
      if (_selected(page, generation)) setState(() => _externalBusy = false);
    }
  }

  String _ctaShown(PageProfile page, Uri target) => switch (page.ctaType) {
    'CALL' => page.contactPhone!.trim(),
    'EMAIL' => page.contactEmail!.trim(),
    _ => target.toString(),
  };

  Future<void> _openCta(
    PageProfile page,
    Uri target,
    BuildContext anchor,
    int generation,
  ) async {
    if (!_selected(page, generation) || _busy || _externalBusy) return;
    final l10n = L10n.of(context),
        type = page.ctaType ?? '',
        shown = _ctaShown(page, target),
        signal = _retired;
    final isLink = target.scheme == 'https',
        origin = SystemShare.originOf(anchor);
    setState(() => _externalBusy = true);
    try {
      final action = await showModalBottomSheet<String>(
        context: context,
        builder: (context) => ValueListenableBuilder<bool>(
          valueListenable: signal,
          builder: (context, retired, _) {
            if (retired || !_selected(page, generation)) {
              return SafeArea(
                child: Padding(
                  padding: const EdgeInsets.all(Space.x16),
                  child: Text(l10n.pageDetailUnavailableTitle),
                ),
              );
            }
            return SafeArea(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(
                      Space.x16,
                      Space.x16,
                      Space.x16,
                      Space.x8,
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          pageCtaLabel(l10n, type),
                          style: const TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        const SizedBox(height: Space.x4),
                        Text(
                          isLink
                              ? l10n.pageCtaSheetLinkBody
                              : l10n.pageCtaSheetContactBody,
                          style: TextStyle(
                            color: context.colors.textMuted,
                            fontSize: 13,
                            height: 1.4,
                          ),
                        ),
                        const SizedBox(height: Space.x8),
                        SelectableText(
                          shown,
                          style: const TextStyle(fontSize: 14),
                        ),
                      ],
                    ),
                  ),
                  if (ExternalLinks.isOpenable(target))
                    ListTile(
                      key: const Key('page-cta-open'),
                      leading: Icon(switch (type) {
                        'CALL' => Icons.call_outlined,
                        'EMAIL' => Icons.mail_outline,
                        _ => Icons.open_in_new,
                      }),
                      title: Text(switch (type) {
                        'CALL' => l10n.externalLinkCall,
                        'EMAIL' => l10n.externalLinkEmail,
                        _ => l10n.externalLinkOpen,
                      }),
                      subtitle: Text(l10n.externalLinkOpenHint),
                      onTap: () => Navigator.of(context).pop('open'),
                    ),
                  ListTile(
                    key: const Key('page-cta-copy'),
                    leading: const Icon(Icons.copy),
                    title: Text(l10n.pageDetailCopy),
                    onTap: () => Navigator.of(context).pop('copy'),
                  ),
                  if (isLink)
                    ListTile(
                      key: const Key('page-cta-share'),
                      leading: const Icon(Icons.ios_share),
                      title: Text(l10n.actionShare),
                      onTap: () => Navigator.of(context).pop('share'),
                    ),
                ],
              ),
            );
          },
        ),
      );
      if (action == null || !_selected(page, generation) || _busy) return;
      final fresh = await _freshExternal(page, generation);
      if (!mounted || fresh == null || !_selected(page, generation)) return;
      if (fresh.ctaType != page.ctaType ||
          fresh.ctaTarget != target ||
          _ctaShown(fresh, target) != shown) {
        _changedExternal(fresh, generation);
        return;
      }
      switch (action) {
        case 'open':
          final opened = await ExternalLinks.open(target);
          if (!opened && mounted && _selected(page, generation)) {
            showMessage(context, l10n.externalLinkFailed, isError: true);
          }
        case 'copy':
          await Clipboard.setData(ClipboardData(text: shown));
          if (mounted && _selected(page, generation)) {
            showMessage(
              context,
              isLink ? l10n.pageDetailLinkCopied : l10n.pageDetailCopied,
            );
          }
        case 'share':
          await SystemShare.shareUri(
            target,
            subject: page.name,
            origin: origin,
          );
      }
    } catch (_) {
      if (mounted && _selected(page, generation)) {
        showMessage(context, l10n.stateErrorGeneric, isError: true);
      }
    } finally {
      if (_selected(page, generation)) setState(() => _externalBusy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final page = _ownsScope ? _page : null;
    final generation = _generation;

    return Scaffold(
      appBar: AppBar(
        title: Text(page?.name ?? l10n.pagesTitle),
        actions: [
          if (page != null && page.canSeeInsights)
            IconButton(
              onPressed: _busy || _externalBusy
                  ? null
                  : () {
                      if (_selected(page, generation)) {
                        context.push('/pages/${page.id}/insights');
                      }
                    },
              icon: const Icon(Icons.insights_outlined),
              tooltip: l10n.pagesInsights,
            ),
          if (page != null && page.canEdit)
            IconButton(
              key: const Key('page-edit-contact'),
              onPressed: _busy || _externalBusy
                  ? null
                  : () => _editContact(page, generation),
              icon: const Icon(Icons.edit_outlined),
              tooltip: l10n.pageEditAction,
            ),
          if (page != null && page.isAdmin)
            IconButton(
              onPressed: _busy || _externalBusy
                  ? null
                  : () {
                      if (_selected(page, generation)) {
                        context.push('/pages/${page.id}/roles');
                      }
                    },
              icon: const Icon(Icons.admin_panel_settings_outlined),
              tooltip: l10n.pageRolesTitle,
            ),
        ],
      ),
      body: !_ownsScope || _deferred
          ? const SizedBox.shrink()
          : _review
          ? EmptyStateView(
              title: l10n.pageDetailReviewTitle,
              message: l10n.pageDetailReviewBody,
              icon: Icons.info_outline,
              action: FilledButton(
                onPressed: _load,
                child: Text(l10n.pageDetailRefresh),
              ),
            )
          : _loading
          ? const LoadingState()
          : _error != null
          ? ErrorStateView(error: _error!, onRetry: _load)
          : page == null
          ? EmptyStateView(
              title: l10n.pageDetailUnavailableTitle,
              message: l10n.pageDetailUnavailableBody,
              icon: Icons.flag_outlined,
            )
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                children: [
                  if (_busy) const LinearProgressIndicator(),
                  if (!page.isPublished)
                    NoticeBanner(
                      message: page.isDraft
                          ? l10n.pageDetailDraftNotice
                          : l10n.pageDetailUnpublishedNotice,
                      icon: Icons.edit_note,
                      tone: NoticeTone.warning,
                      onAction: page.canEdit && !_busy && !_externalBusy
                          ? () => _publish(page, generation)
                          : null,
                      actionLabel: page.canEdit ? l10n.pageDetailPublish : null,
                    ),
                  Padding(
                    padding: const EdgeInsets.all(Space.x16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Container(
                              width: 56,
                              height: 56,
                              alignment: Alignment.center,
                              decoration: BoxDecoration(
                                color: colors.surfaceSunken,
                                borderRadius: BorderRadius.circular(Radii.md),
                              ),
                              child: Icon(
                                Icons.flag_outlined,
                                size: 26,
                                color: colors.textMuted,
                              ),
                            ),
                            const SizedBox(width: Space.x12),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Row(
                                    children: [
                                      Flexible(
                                        child: Text(
                                          page.name,
                                          overflow: TextOverflow.ellipsis,
                                          style: const TextStyle(
                                            fontSize: 18,
                                            fontWeight: FontWeight.w700,
                                          ),
                                        ),
                                      ),
                                      if (page.verified) ...[
                                        const SizedBox(width: Space.x6),
                                        Icon(
                                          Icons.verified,
                                          size: 16,
                                          color: colors.accent,
                                        ),
                                      ],
                                    ],
                                  ),
                                  Text(
                                    [
                                      l10n.pageDetailFollowerCount(
                                        page.followerCount,
                                        compactCount(page.followerCount),
                                      ),
                                      if (page.category != null) page.category!,
                                    ].join(' · '),
                                    style: TextStyle(
                                      color: colors.textMuted,
                                      fontSize: 12,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                        if (page.description != null &&
                            page.description!.isNotEmpty) ...[
                          const SizedBox(height: Space.x12),
                          Text(
                            page.description!,
                            style: const TextStyle(fontSize: 14, height: 1.45),
                          ),
                        ],
                        const SizedBox(height: Space.x16),
                        Row(
                          children: [
                            Expanded(
                              child: page.viewerFollows
                                  ? OutlinedButton(
                                      onPressed:
                                          _busy ||
                                              _externalBusy ||
                                              !page.isPublished
                                          ? null
                                          : () =>
                                                _toggleFollow(page, generation),
                                      child: Text(l10n.actionFollowing),
                                    )
                                  : FilledButton(
                                      onPressed:
                                          _busy ||
                                              _externalBusy ||
                                              !page.isPublished
                                          ? null
                                          : () =>
                                                _toggleFollow(page, generation),
                                      child: Text(l10n.actionFollow),
                                    ),
                            ),
                            if (page.hasCta) ...[
                              const SizedBox(width: Space.x8),
                              Expanded(
                                child: Builder(
                                  builder: (anchor) => OutlinedButton.icon(
                                    key: const Key('page-cta'),
                                    onPressed: _busy || _externalBusy
                                        ? null
                                        : () => _openCta(
                                            page,
                                            page.ctaTarget!,
                                            anchor,
                                            generation,
                                          ),
                                    icon: Icon(switch (page.ctaType) {
                                      'CALL' => Icons.phone_outlined,
                                      'EMAIL' => Icons.mail_outline,
                                      _ => Icons.open_in_new,
                                    }, size: 18),
                                    label: Text(
                                      pageCtaLabel(l10n, page.ctaType!),
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                  ),
                                ),
                              ),
                            ],
                          ],
                        ),
                      ],
                    ),
                  ),
                  if (page.hasContact)
                    _PageSection(
                      key: const Key('page-contact-card'),
                      title: l10n.pageDetailContact,
                      children: [
                        if (_present(page.contactPhone))
                          _ContactRow(
                            icon: Icons.phone_outlined,
                            value: page.contactPhone!.trim(),
                            onCopy: _busy || _externalBusy
                                ? null
                                : () => _contactAction(
                                    page,
                                    generation,
                                    'phone',
                                    page.contactPhone!.trim(),
                                  ),
                            onOpen:
                                _busy ||
                                    _externalBusy ||
                                    (PageContactRules.isValidPhone(
                                              page.contactPhone!.trim(),
                                            )
                                            ? PageContactRules.telUri(
                                                page.contactPhone!,
                                              )
                                            : null) ==
                                        null
                                ? null
                                : () => _contactAction(
                                    page,
                                    generation,
                                    'phone',
                                    page.contactPhone!.trim(),
                                    open:
                                        PageContactRules.isValidPhone(
                                          page.contactPhone!.trim(),
                                        )
                                        ? PageContactRules.telUri(
                                            page.contactPhone!,
                                          )
                                        : null,
                                  ),
                            target:
                                PageContactRules.isValidPhone(
                                  page.contactPhone!.trim(),
                                )
                                ? PageContactRules.telUri(page.contactPhone!)
                                : null,
                            label: l10n.pageContactPhoneLabel(
                              page.contactPhone!.trim(),
                            ),
                          ),
                        if (_present(page.contactEmail))
                          _ContactRow(
                            icon: Icons.mail_outline,
                            value: page.contactEmail!.trim(),
                            onCopy: _busy || _externalBusy
                                ? null
                                : () => _contactAction(
                                    page,
                                    generation,
                                    'email',
                                    page.contactEmail!.trim(),
                                  ),
                            onOpen:
                                _busy ||
                                    _externalBusy ||
                                    (PageContactRules.isValidEmail(
                                              page.contactEmail!.trim(),
                                            )
                                            ? PageContactRules.mailtoUri(
                                                page.contactEmail!,
                                              )
                                            : null) ==
                                        null
                                ? null
                                : () => _contactAction(
                                    page,
                                    generation,
                                    'email',
                                    page.contactEmail!.trim(),
                                    open:
                                        PageContactRules.isValidEmail(
                                          page.contactEmail!.trim(),
                                        )
                                        ? PageContactRules.mailtoUri(
                                            page.contactEmail!,
                                          )
                                        : null,
                                  ),
                            target:
                                PageContactRules.isValidEmail(
                                  page.contactEmail!.trim(),
                                )
                                ? PageContactRules.mailtoUri(page.contactEmail!)
                                : null,
                            label: l10n.pageContactEmailLabel(
                              page.contactEmail!.trim(),
                            ),
                          ),
                        if (_present(page.contactAddress))
                          _ContactRow(
                            icon: Icons.place_outlined,
                            value: page.contactAddress!.trim(),
                            onCopy: _busy || _externalBusy
                                ? null
                                : () => _contactAction(
                                    page,
                                    generation,
                                    'address',
                                    page.contactAddress!.trim(),
                                  ),
                            label: l10n.pageContactAddressLabel(
                              page.contactAddress!.trim(),
                            ),
                          ),
                        if (_present(page.websiteUrl))
                          _ContactRow(
                            icon: Icons.link,
                            value: page.websiteUrl!.trim(),
                            onCopy: _busy || _externalBusy
                                ? null
                                : () => _contactAction(
                                    page,
                                    generation,
                                    'website',
                                    page.websiteUrl!.trim(),
                                  ),
                            onOpen:
                                _busy ||
                                    _externalBusy ||
                                    (ExternalLinks.webLink(page.websiteUrl)) ==
                                        null
                                ? null
                                : () => _contactAction(
                                    page,
                                    generation,
                                    'website',
                                    page.websiteUrl!.trim(),
                                    open: ExternalLinks.webLink(
                                      page.websiteUrl,
                                    ),
                                  ),
                            target: ExternalLinks.webLink(page.websiteUrl),
                            label: l10n.pageContactWebsiteLabel(
                              page.websiteUrl!.trim(),
                            ),
                          ),
                      ],
                    ),
                  if (page.canEdit && !page.verified && page.isPublished)
                    _PageSection(
                      children: [
                        if (_verificationLoading)
                          const LinearProgressIndicator()
                        else if (_verificationError != null ||
                            _verificationReview)
                          NoticeBanner(
                            message: _verificationReview
                                ? l10n.pageVerificationUnconfirmed
                                : l10n.pageVerificationStatusUnavailable,
                            icon: Icons.info_outline,
                            tone: NoticeTone.warning,
                            onAction: () => _loadVerification(page, generation),
                            actionLabel: l10n.pageVerificationRefresh,
                          )
                        else if (_verificationPending)
                          ListTile(
                            leading: const Icon(Icons.hourglass_empty),
                            title: Text(l10n.pageVerificationPending),
                            subtitle: Text(l10n.pageDetailVerificationSubtitle),
                          )
                        else ...[
                          if (_verification.isNotEmpty &&
                              _verification.first.state == 'REJECTED')
                            ListTile(
                              leading: const Icon(Icons.info_outline),
                              title: Text(l10n.pageVerificationRejected),
                              subtitle: _verification.first.decisionNote == null
                                  ? null
                                  : Text(_verification.first.decisionNote!),
                            ),
                          ListTile(
                            onTap: _busy || _externalBusy
                                ? null
                                : () => _requestVerification(page, generation),
                            leading: const Icon(Icons.verified_outlined),
                            title: Text(l10n.pageDetailRequestVerification),
                            subtitle: Text(
                              l10n.pageDetailVerificationSubtitle,
                              style: TextStyle(
                                color: colors.textMuted,
                                fontSize: 12,
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                  if (page.canPublish)
                    _PageSection(
                      children: [
                        ListTile(
                          onTap: _busy || _externalBusy
                              ? null
                              : () => _composeAsPage(page, generation),
                          leading: const Icon(Icons.edit_outlined),
                          title: Text(l10n.pageDetailPostAsPage),
                          subtitle: Text(
                            l10n.pageDetailPostAsPageSubtitle,
                            style: TextStyle(
                              color: colors.textMuted,
                              fontSize: 12,
                            ),
                          ),
                        ),
                      ],
                    ),
                  _PostsSection(
                    posts: _posts,
                    loading: _postsLoading,
                    error: _postsError,
                    appendError: _postsAppendError,
                    appending: _postsAppending,
                    hasMore: _postsCursor != null,
                    allowMore: !_busy,
                    onMore: () => _loadPosts(page, generation, append: true),
                    onRetry: () => _loadPosts(page, generation),
                    canPublish: page.canPublish,
                    available: page.isPublished,
                    scopeCurrent: (post) =>
                        _selected(page, generation) &&
                        !_busy &&
                        _posts.any((row) => identical(row, post)),
                    scopeRetired: _retired,
                    onRemoved: (post) {
                      if (_selected(page, generation)) {
                        setState(
                          () => _posts = _posts
                              .where((row) => row.id != post.id)
                              .toList(),
                        );
                      }
                    },
                    onEdited: (post) {
                      if (_selected(page, generation)) {
                        setState(
                          () => _posts = [
                            for (final row in _posts)
                              row.id == post.id ? post : row,
                          ],
                        );
                      }
                    },
                  ),
                  const SizedBox(height: Space.x32),
                ],
              ),
            ),
    );
  }
}

/// The page's own posts.
///
/// Loading, failed, nonpublic and a current bounded visible window are distinct.
/// Neither a failed read nor an empty window proves that a page has never posted.
class _PostsSection extends StatelessWidget {
  const _PostsSection({
    required this.posts,
    required this.loading,
    required this.error,
    required this.appendError,
    required this.appending,
    required this.hasMore,
    required this.allowMore,
    required this.onMore,
    required this.onRetry,
    required this.canPublish,
    required this.available,
    required this.scopeCurrent,
    required this.scopeRetired,
    required this.onRemoved,
    required this.onEdited,
  });

  final List<Post> posts;
  final bool loading, appending, hasMore, allowMore;
  final Object? error, appendError;
  final Future<void> Function() onRetry, onMore;
  final bool available;
  final bool Function(Post) scopeCurrent;
  final ValueNotifier<bool> scopeRetired;
  final void Function(Post) onRemoved, onEdited;

  /// Changes only the empty-state wording — a role holder is told they can post, a visitor is not invited
  /// to an action they cannot take.
  final bool canPublish;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    if (!available) {
      return _PageSection(
        title: l10n.profilePosts,
        children: [ListTile(title: Text(l10n.pageDetailTimelineUnavailable))],
      );
    }
    if (loading) {
      return _PageSection(
        title: l10n.profilePosts,
        children: const [
          Padding(
            padding: EdgeInsets.symmetric(vertical: Space.x24),
            child: Center(child: CircularProgressIndicator.adaptive()),
          ),
        ],
      );
    }

    if (error != null) {
      return _PageSection(
        title: l10n.profilePosts,
        children: [
          ListTile(
            leading: Icon(Icons.cloud_off_outlined, color: colors.textMuted),
            title: Text(describeError(error!)),
            trailing: TextButton(
              onPressed: onRetry,
              child: Text(l10n.actionRetry),
            ),
          ),
        ],
      );
    }

    if (posts.isEmpty) {
      return _PageSection(
        title: l10n.profilePosts,
        children: [
          ListTile(title: Text(l10n.pageDetailTimelineWindow)),
          ListTile(
            leading: Icon(Icons.article_outlined, color: colors.textMuted),
            title: Text(
              hasMore
                  ? l10n.pageDetailEmptyContinuation
                  : l10n.pageDetailNoPostsTitle,
            ),
            subtitle: Text(
              hasMore
                  ? l10n.pageDetailTimelineWindow
                  : canPublish
                  ? l10n.pageDetailNoPostsEditor
                  : l10n.pageDetailNoPostsVisitor,
              style: TextStyle(color: colors.textMuted, fontSize: 12),
            ),
          ),
          if (hasMore) _more(context),
        ],
      );
    }

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: Space.x16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const SizedBox(height: Space.x8),
          Text(
            l10n.profilePosts,
            style: TextStyle(
              color: colors.textMuted,
              fontSize: 12,
              fontWeight: FontWeight.w600,
            ),
          ),
          const SizedBox(height: Space.x8),
          Text(
            l10n.pageDetailTimelineWindow,
            style: TextStyle(color: colors.textMuted, fontSize: 12),
          ),
          const SizedBox(height: Space.x8),
          // The same PostCard the feed uses, so a page post reacts, comments, saves and reports exactly
          // as any other post does. A bespoke read-only row here would be a second card to keep in step,
          // and the first thing it would lose is the report affordance.
          for (final post in posts)
            Padding(
              padding: const EdgeInsets.only(bottom: Space.x12),
              child: PostCard(
                key: ValueKey(post.id),
                post: post,
                privateScopeCurrent: () => scopeCurrent(post),
                privateScopeRetired: scopeRetired,
                onRemoved: () => onRemoved(post),
                onEdited: onEdited,
              ),
            ),
          if (hasMore) _more(context),
        ],
      ),
    );
  }

  Widget _more(BuildContext context) {
    final l10n = L10n.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: Space.x12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (appendError != null)
            Text(
              l10n.pageDetailMoreUnavailable,
              style: TextStyle(color: context.colors.textMuted),
            ),
          TextButton(
            key: const Key('page-timeline-more'),
            onPressed: appending || !allowMore ? null : onMore,
            child: appending
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator.adaptive(),
                  )
                : Text(
                    appendError != null
                        ? l10n.actionRetry
                        : l10n.ownListLoadMore,
                  ),
          ),
        ],
      ),
    );
  }
}

bool _present(String? value) => value != null && value.trim().isNotEmpty;

class _ContactRow extends StatelessWidget {
  const _ContactRow({
    required this.icon,
    required this.value,
    required this.label,
    this.target,
    this.onOpen,
    this.onCopy,
  });

  final IconData icon;
  final String value;

  /// Where tapping the row goes (`tel:`, `mailto:` or a web link), or null for a detail with nowhere to open,
  /// such as a street address. Copy stays on every row either way.
  final Uri? target;
  final VoidCallback? onOpen, onCopy;

  /// What a screen reader announces, e.g. "Phone: +91 98765 43210" — the icon alone says nothing.
  final String label;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final link = target;
    return ListTile(
      dense: true,
      minTileHeight: 48,
      leading: Icon(icon, size: 18),
      onTap: onOpen,
      title: Semantics(
        label: label,
        hint: link == null ? null : l10n.externalLinkOpenHint,
        excludeSemantics: true,
        child: Text(
          value,
          style: TextStyle(
            fontSize: 13,
            color: link == null ? null : context.colors.accentText,
          ),
        ),
      ),
      trailing: IconButton(
        onPressed: onCopy,
        icon: const Icon(Icons.copy, size: 16),
        tooltip: l10n.pageDetailCopy,
      ),
    );
  }
}

class _VerificationEvidenceDialog extends StatefulWidget {
  const _VerificationEvidenceDialog();
  @override
  State<_VerificationEvidenceDialog> createState() =>
      _VerificationEvidenceDialogState();
}

class _VerificationEvidenceDialogState
    extends State<_VerificationEvidenceDialog> {
  final _evidence = TextEditingController();
  @override
  void dispose() {
    _evidence.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context), text = _evidence.text.trim();
    final valid = text.isEmpty || PageContactRules.isValidWebsiteUrl(text);
    return AlertDialog(
      title: Text(l10n.pageDetailRequestVerification),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            l10n.pageDetailVerificationBody,
            style: const TextStyle(fontSize: 13, height: 1.4),
          ),
          const SizedBox(height: Space.x12),
          TextField(
            controller: _evidence,
            autofocus: true,
            keyboardType: TextInputType.url,
            maxLength: 500,
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(
              labelText: l10n.pageDetailVerificationLink,
              errorText: valid ? null : l10n.pageVerificationLinkInvalid,
            ),
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(l10n.actionCancel),
        ),
        TextButton(
          onPressed: valid
              ? () => Navigator.of(
                  context,
                ).pop(text.isEmpty ? <String>[] : [text])
              : null,
          child: Text(l10n.actionSend),
        ),
      ],
    );
  }
}

// Keep the section border/background while giving interactive rows their own ink surface.
class _PageSection extends StatelessWidget {
  const _PageSection({super.key, this.title, required this.children});
  final String? title;
  final List<Widget> children;
  @override
  Widget build(BuildContext context) => SettingsSection(
    title: title,
    children: [
      for (final child in children)
        Material(color: Colors.transparent, child: child),
    ],
  );
}
