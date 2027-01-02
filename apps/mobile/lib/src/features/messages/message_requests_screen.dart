import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/message.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// The message-request queue: first messages from people the viewer has no relationship with.
///
/// Two properties are stated on screen because they are the safety design and a user has to understand
/// them to make a choice:
///
///  - the sender **cannot tell** whether a request was read, declined or ignored;
///  - declining is **permanent**, so it is confirmed rather than one tap.
class MessageRequestsScreen extends StatefulWidget {
  const MessageRequestsScreen({super.key});

  @override
  State<MessageRequestsScreen> createState() => _MessageRequestsScreenState();
}

class _MessageRequestsScreenState extends State<MessageRequestsScreen> {
  List<MessageRequest> _requests = const [];
  Object? _error;
  bool _loading = true;
  final _busy = <String>{};
  final _selected = <MessageRequest>{};
  // Keep attempted IDs in this screen/session, including ambiguous outcomes.
  // Refreshing the tray is read-only and never enables a duplicate decline.
  final _bulkAttempted = <String>{};
  final _bulkAcknowledged = <String>{};
  bool _bulkMode = false, _bulkConfirming = false, _bulkRunning = false;
  bool _routeVisible = true;
  int _bulkRevision = 0;
  int? _bulkTrayEpoch;
  (int, int, int)? _bulkResult;

  late final Services _services;
  late int _scopeSession, _scopeEpoch;
  String? _scopeViewer;
  StreamSubscription<void>? _scopeChanges;
  int _loadGeneration = 0;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scopeSession = _services.api.sessionGeneration;
    _scopeEpoch = _services.api.credentialEpoch;
    _scopeViewer = _services.session.profileCacheOwner;
    _services.session.addListener(_onScopeChanged);
    _scopeChanges = _services.api.credentialEpochChanges.listen(
      (_) => _onScopeChanged(),
    );
    _load();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final visible = ModalRoute.of(context)?.isCurrent ?? true;
    // The confirmation dialog is this screen's own transient route.
    // Once a batch is running, any route departure retires its chain.
    if (!visible && _routeVisible && !_bulkConfirming) _retireBulk();
    _routeVisible = visible;
  }

  void _retireBulk({bool keepResult = false}) {
    _bulkRevision++;
    _bulkMode = false;
    _bulkConfirming = false;
    _bulkRunning = false;
    _selected.clear();
    if (!keepResult) _bulkResult = null;
  }

  @override
  void dispose() {
    _scopeChanges?.cancel();
    _services.session.removeListener(_onScopeChanged);
    super.dispose();
  }

  bool get _ownsScope =>
      _scopeViewer != null &&
      _scopeViewer == _services.session.profileCacheOwner &&
      _scopeSession == _services.api.sessionGeneration;

  void _onScopeChanged() {
    if (!mounted) return;
    final session = _services.api.sessionGeneration;
    final viewer = _services.session.profileCacheOwner;
    final epoch = _services.api.credentialEpoch;
    if (_scopeSession == session && _scopeViewer == viewer) {
      if (_scopeEpoch != epoch) {
        _scopeEpoch = epoch;
        setState(_retireBulk);
      }
      return;
    }
    _scopeSession = session;
    _scopeEpoch = epoch;
    _scopeViewer = viewer;
    _loadGeneration++;
    setState(() {
      _requests = const [];
      _retireBulk();
      _bulkAttempted.clear();
      _bulkAcknowledged.clear();
      _bulkTrayEpoch = null;
      _busy.clear();
      _error = null;
      _loading = true;
    });
    if (viewer != null) _load();
  }

  Future<void> _load() async {
    if (!mounted || !_ownsScope || _bulkRunning || _bulkConfirming) return;
    final generation = ++_loadGeneration;
    final epoch = _services.api.credentialEpoch;
    bool current() => mounted && _ownsScope && generation == _loadGeneration;
    setState(() {
      _loading = true;
      _error = null;
      _retireBulk(keepResult: true);
    });
    try {
      final requests = await _services.messages.requests();
      if (!mounted || !current()) return;
      setState(() {
        _requests = requests
            .where((row) => !_bulkAcknowledged.contains(row.requestId))
            .toList();
        _bulkTrayEpoch = epoch;
        _loading = false;
      });
    } catch (error) {
      if (!mounted || !current()) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  bool _currentRow(MessageRequest request) =>
      _ownsScope &&
      !_loading &&
      _error == null &&
      !_bulkAttempted.contains(request.requestId) &&
      _requests.any((row) => identical(row, request)) &&
      request.viewerId == _scopeViewer;

  bool get _bulkVisible =>
      mounted && _ownsScope && (ModalRoute.of(context)?.isCurrent ?? true);

  bool get _canReview =>
      _bulkVisible &&
      !_bulkConfirming &&
      !_bulkRunning &&
      !_loading &&
      _error == null &&
      _busy.isEmpty;

  bool get _canSelect => _canReview && _bulkTrayEpoch == _scopeEpoch;

  void _select(MessageRequest request, bool selected) {
    if (!_bulkMode || !_canSelect || !_currentRow(request)) return;
    setState(() {
      if (selected) {
        _selected.add(request);
      } else {
        _selected.remove(request);
      }
    });
  }

  Future<void> _declineSelected() async {
    if (!_bulkMode || !_canSelect || _selected.isEmpty) return;
    // Use only exact rows in this currently displayed tray, in its order.
    final selected = _requests
        .where(_selected.contains)
        .toList(growable: false);
    if (selected.length != _selected.length || !selected.every(_currentRow)) {
      return;
    }
    final revision = _bulkRevision,
        generation = _loadGeneration,
        epoch = _services.api.credentialEpoch,
        session = _scopeSession;
    final owner = _scopeViewer;
    bool current() =>
        _bulkVisible &&
        revision == _bulkRevision &&
        generation == _loadGeneration &&
        session == _scopeSession &&
        epoch == _services.api.credentialEpoch &&
        owner == _scopeViewer;
    setState(() => _bulkConfirming = true);
    final l10n = L10n.of(context);
    final ok = await confirmDestructive(
      context,
      title: l10n.messageRequestsBulkConfirmTitle,
      message: l10n.messageRequestsBulkConfirmBody(selected.length),
      confirmLabel: l10n.messageRequestsBulkDecline,
      cancelLabel: l10n.actionCancel,
    );
    if (!mounted || revision != _bulkRevision) return;
    setState(() => _bulkConfirming = false);
    if (!ok || !current() || !selected.every(_currentRow)) return;
    setState(() {
      _bulkRunning = true;
      _bulkResult = null;
    });
    var acknowledged = 0;
    var attempted = 0;
    for (final request in selected) {
      if (!current() || !_bulkRunning || !_currentRow(request)) break;
      // An uncertain receipt must not enable a second dispatch of this ID.
      setState(() => _bulkAttempted.add(request.requestId));
      attempted++;
      try {
        await _services.messages.declineRequest(request);
        if (!current() || !_bulkRunning) return;
        acknowledged++;
        setState(() {
          _bulkAcknowledged.add(request.requestId);
          _requests = _requests
              .where((row) => row.requestId != request.requestId)
              .toList();
          _selected.remove(request);
        });
      } catch (_) {
        // Stop before the next selected row on any missing exact receipt.
        // Absence on a later tray read is not proof of this operation.
        break;
      }
    }
    if (!current() || !_bulkRunning) return;
    setState(() {
      _retireBulk();
      _bulkResult = (
        acknowledged,
        attempted - acknowledged,
        selected.length - attempted,
      );
    });
  }

  Future<void> _decisionError(Object error, bool Function() current) async {
    if (!mounted || !current()) return;
    showMessage(context, describeError(error), isError: true);
    // Opposite terminal decisions on another device return CONFLICT.
    // Read the current caller's own tray once; never retry the mutation
    // or infer the opposing outcome from the error.
    if (error is ApiException &&
        error.status == 409 &&
        error.code == 'CONFLICT') {
      await _load();
    }
  }

  Future<void> _accept(MessageRequest request) async {
    if (_bulkMode ||
        _bulkConfirming ||
        _bulkRunning ||
        !_currentRow(request) ||
        _busy.contains(request.requestId)) {
      return;
    }
    final session = _scopeSession;
    bool current() =>
        mounted &&
        _ownsScope &&
        session == _scopeSession &&
        request.viewerId == _scopeViewer;
    setState(() => _busy.add(request.requestId));
    try {
      final conversationId = await _services.messages.acceptRequest(request);
      if (!mounted || !current()) return;
      _loadGeneration++;
      setState(() {
        _requests = _requests
            .where((r) => r.requestId != request.requestId)
            .toList();
        _loading = false;
      });
      // Follow only the exact receipt's conversation after acceptance.
      context.push('/messages/${Uri.encodeComponent(conversationId)}');
    } catch (error) {
      await _decisionError(error, current);
    } finally {
      if (current()) setState(() => _busy.remove(request.requestId));
    }
  }

  Future<void> _decline(MessageRequest request) async {
    if (_bulkMode ||
        _bulkConfirming ||
        _bulkRunning ||
        !_currentRow(request) ||
        _busy.contains(request.requestId)) {
      return;
    }
    final session = _scopeSession;
    bool current() =>
        mounted &&
        _ownsScope &&
        session == _scopeSession &&
        request.viewerId == _scopeViewer;
    final l10n = L10n.of(context);
    final ok = await confirmDestructive(
      context,
      title: l10n.messageRequestsDeclineTitle,
      message: l10n.messageRequestsDeclineBody,
      confirmLabel: l10n.requestsDecline,
      cancelLabel: l10n.actionCancel,
    );
    if (!ok ||
        !current() ||
        _bulkMode ||
        _bulkConfirming ||
        _bulkRunning ||
        !_currentRow(request) ||
        _busy.contains(request.requestId)) {
      return;
    }

    setState(() => _busy.add(request.requestId));
    try {
      await _services.messages.declineRequest(request);
      if (!mounted || !current()) return;
      _loadGeneration++;
      setState(() {
        _requests = _requests
            .where((r) => r.requestId != request.requestId)
            .toList();
        _loading = false;
      });
    } catch (error) {
      await _decisionError(error, current);
    } finally {
      if (current()) setState(() => _busy.remove(request.requestId));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.messagesRequests)),
      body: !_ownsScope || _loading
          ? const LoadingState()
          : _error != null
          ? ErrorStateView(error: _error!, onRetry: _load)
          : _requests.isEmpty && _bulkResult == null && !_bulkRunning
          ? EmptyStateView(
              title: l10n.communityModerationRequestsEmptyTitle,
              message: l10n.messageRequestsEmptyBody,
              icon: Icons.mark_email_read_outlined,
            )
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                children: [
                  NoticeBanner(
                    message: l10n.messagesRequestExplainer,
                    icon: Icons.lock_outline,
                  ),
                  if (_bulkResult case (
                    final confirmed,
                    final unknown,
                    final unsent,
                  ))
                    NoticeBanner(
                      message: l10n.messageRequestsBulkResult(
                        confirmed,
                        unknown,
                        unsent,
                      ),
                      icon: Icons.info_outline,
                      tone: unknown > 0 || unsent > 0
                          ? NoticeTone.warning
                          : NoticeTone.neutral,
                    ),
                  if (!_bulkRunning &&
                      !_bulkMode &&
                      (_bulkTrayEpoch != _scopeEpoch ||
                          _requests.any(
                            (row) => _bulkAttempted.contains(row.requestId),
                          )))
                    Align(
                      alignment: AlignmentDirectional.centerStart,
                      child: TextButton(
                        key: const Key('request-bulk-review'),
                        onPressed: _canReview ? _load : null,
                        child: Text(l10n.communityOwnPendingRefresh),
                      ),
                    ),
                  if (_requests.isEmpty && !_bulkRunning)
                    Padding(
                      padding: const EdgeInsets.all(Space.x16),
                      child: Text(l10n.messageRequestsEmptyBody),
                    ),
                  if (_bulkRunning)
                    const Padding(
                      padding: EdgeInsets.all(Space.x16),
                      child: Center(child: CircularProgressIndicator()),
                    )
                  else if (_bulkMode)
                    Padding(
                      padding: const EdgeInsets.all(Space.x16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            l10n.messageRequestsBulkSelected(_selected.length),
                          ),
                          Wrap(
                            spacing: Space.x8,
                            children: [
                              TextButton(
                                onPressed: _canSelect
                                    ? () => setState(_retireBulk)
                                    : null,
                                child: Text(l10n.actionCancel),
                              ),
                              FilledButton(
                                key: const Key('request-bulk-decline'),
                                onPressed: _canSelect && _selected.isNotEmpty
                                    ? _declineSelected
                                    : null,
                                child: Text(l10n.messageRequestsBulkDecline),
                              ),
                            ],
                          ),
                        ],
                      ),
                    )
                  else if (_requests.any(_currentRow))
                    Align(
                      alignment: AlignmentDirectional.centerStart,
                      child: TextButton(
                        key: const Key('request-bulk-select'),
                        onPressed: _canSelect
                            ? () => setState(() {
                                _bulkMode = true;
                                _bulkResult = null;
                              })
                            : null,
                        child: Text(l10n.messageRequestsBulkSelect),
                      ),
                    ),
                  for (final request in _requests)
                    Container(
                      padding: const EdgeInsets.all(Space.x16),
                      decoration: BoxDecoration(
                        border: Border(
                          bottom: BorderSide(color: colors.border),
                        ),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              if (_bulkMode)
                                Checkbox(
                                  key: ValueKey(
                                    'request-select-${request.requestId}',
                                  ),
                                  semanticLabel: request.title,
                                  value: _selected.contains(request),
                                  onChanged: _canSelect && _currentRow(request)
                                      ? (selected) =>
                                            _select(request, selected == true)
                                      : null,
                                ),
                              Avatar(
                                label: request.title,
                                seed: request.senderId,
                              ),
                              const SizedBox(width: Space.x12),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      request.title,
                                      style: const TextStyle(
                                        fontWeight: FontWeight.w600,
                                        fontSize: 14,
                                      ),
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                    Text(
                                      [
                                            if (request.senderHandle != null)
                                              '@${request.senderHandle}',
                                            relativeTime(request.createdAt),
                                            if (request.messageCount > 1)
                                              l10n.messageRequestsCount(
                                                request.messageCount,
                                              ),
                                          ]
                                          .where((part) => part.isNotEmpty)
                                          .join(' · '),
                                      style: TextStyle(
                                        color: colors.textMuted,
                                        fontSize: 12,
                                      ),
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                          if (request.preview != null &&
                              request.preview!.isNotEmpty) ...[
                            const SizedBox(height: Space.x12),
                            Container(
                              width: double.infinity,
                              padding: const EdgeInsets.all(Space.x12),
                              decoration: BoxDecoration(
                                color: colors.surfaceSunken,
                                borderRadius: BorderRadius.circular(Radii.md),
                              ),
                              child: Text(
                                request.preview!,
                                maxLines: 4,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                  fontSize: 13,
                                  height: 1.4,
                                ),
                              ),
                            ),
                          ],
                          const SizedBox(height: Space.x12),
                          if (_bulkAttempted.contains(request.requestId))
                            Text(l10n.messageRequestsBulkReviewRow)
                          else if (_bulkMode || _bulkRunning)
                            const SizedBox.shrink()
                          else if (_busy.contains(request.requestId))
                            const Center(
                              child: SizedBox(
                                width: 18,
                                height: 18,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                ),
                              ),
                            )
                          else
                            Row(
                              children: [
                                Expanded(
                                  child: FilledButton(
                                    onPressed: () => _accept(request),
                                    child: Text(l10n.requestsAccept),
                                  ),
                                ),
                                const SizedBox(width: Space.x8),
                                Expanded(
                                  child: OutlinedButton(
                                    onPressed: () => _decline(request),
                                    child: Text(l10n.requestsDecline),
                                  ),
                                ),
                              ],
                            ),
                        ],
                      ),
                    ),
                  const SizedBox(height: Space.x24),
                ],
              ),
            ),
    );
  }
}
