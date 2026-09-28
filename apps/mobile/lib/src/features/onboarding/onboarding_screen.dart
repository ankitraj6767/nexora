import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:image_picker/image_picker.dart';

import '../../config/environment.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/app_config.dart';
import '../../models/community.dart';
import '../../models/search.dart';
import '../../models/settings.dart';
import '../../models/user_summary.dart';
import '../../services/media_service.dart';
import '../../services/services.dart';
import '../../theme/brand.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../util/l10n_format.dart';
import '../../widgets/post_media.dart';
import '../../widgets/states.dart';
import '../profile/handle_editor.dart';
import '../profile/interests.dart';
import '../settings/notification_settings_screen.dart';

/// Onboarding.
///
/// Every step is **skippable** and every step does real work — the photo step uploads through the media
/// pipeline and sets `avatarMediaId`, the username step changes the handle through `PATCH /users/me/handle`,
/// the profile step writes through `PATCH /users/me/profile`, the interests step replaces the account's
/// topics with `PUT /users/me/interests`, the people step actually follows, the notifications step writes
/// preferences and only then asks the OS, and the privacy step actually writes a privacy setting. A tour
/// that collects answers and discards them is worse than no tour, because the user believes they have
/// configured something.
///
/// There is no display-name step: no route changes the display name after registration, where it was
/// already chosen.
class OnboardingScreen extends StatefulWidget {
  const OnboardingScreen({super.key});

  @override
  State<OnboardingScreen> createState() => _OnboardingScreenState();
}

class _OnboardingScreenState extends State<OnboardingScreen> {
  final _controller = PageController();
  int _index = 0;

  static const _steps = 8;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _next() {
    if (_index >= _steps - 1) {
      _finish();
      return;
    }
    _controller.nextPage(duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
  }

  void _finish() {
    NexoraScope.of(context).analytics.record('onboarding_completed');
    context.go('/feed');
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    return Scaffold(
      appBar: AppBar(
        automaticallyImplyLeading: false,
        title: Row(
          children: [
            for (var step = 0; step < _steps; step++)
              Expanded(
                child: Container(
                  height: 3,
                  margin: const EdgeInsetsDirectional.only(end: Space.x4),
                  decoration: BoxDecoration(
                    color: step <= _index ? colors.accent : colors.border,
                    borderRadius: BorderRadius.circular(999),
                  ),
                ),
              ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: _finish,
            child: Text(l10n.actionSkip),
          ),
        ],
      ),
      body: PageView(
        controller: _controller,
        physics: const NeverScrollableScrollPhysics(),
        onPageChanged: (index) => setState(() => _index = index),
        children: [
          _WelcomeStep(onNext: _next),
          _PhotoStep(onNext: _next),
          _HandleStep(onNext: _next),
          _ProfileStep(onNext: _next),
          OnboardingInterestsStep(onNext: _next, skip: _NotNow(onPressed: _next)),
          _PeopleStep(onNext: _next),
          _NotificationsStep(onNext: _next),
          _PrivacyStep(onDone: _finish),
        ],
      ),
    );
  }
}

class _WelcomeStep extends StatelessWidget {
  const _WelcomeStep({required this.onNext});

  final VoidCallback onNext;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    return Padding(
      padding: const EdgeInsets.all(Space.x24),
      child: Column(
        children: [
          const Spacer(),
          Text(
            Brand.name,
            style: Theme.of(context).textTheme.headlineMedium?.copyWith(
                  fontWeight: FontWeight.w700,
                  color: colors.accent,
                ),
          ),
          const SizedBox(height: Space.x12),
          Text(
            l10n.onboardingWelcomeTitle,
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.titleLarge,
          ),
          const SizedBox(height: Space.x8),
          Text(
            l10n.onboardingWelcomeBody,
            textAlign: TextAlign.center,
            style: TextStyle(color: colors.textMuted, height: 1.45),
          ),
          const Spacer(),
          SizedBox(
            width: double.infinity,
            child: FilledButton(onPressed: onNext, child: Text(l10n.actionNext)),
          ),
        ],
      ),
    );
  }
}

/// The username: shown as it is, changeable if the person wants a different one. Registration already chose
/// a handle, so "Not now" keeps it.
class _HandleStep extends StatelessWidget {
  const _HandleStep({required this.onNext});

  final VoidCallback onNext;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return SingleChildScrollView(
      padding: const EdgeInsetsDirectional.all(Space.x24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: Space.x16),
          Text(l10n.onboardingHandleTitle, style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: Space.x8),
          Text(l10n.onboardingHandleBody, style: TextStyle(color: colors.textMuted, height: 1.45)),
          const SizedBox(height: Space.x24),
          HandleEditor(onChanged: (_) => onNext()),
          const SizedBox(height: Space.x8),
          _NotNow(onPressed: onNext),
        ],
      ),
    );
  }
}

class _ProfileStep extends StatefulWidget {
  const _ProfileStep({required this.onNext});

  final VoidCallback onNext;

  @override
  State<_ProfileStep> createState() => _ProfileStepState();
}

class _ProfileStepState extends State<_ProfileStep> {
  final _bio = TextEditingController();
  final _location = TextEditingController();
  bool _saving = false;

  @override
  void dispose() {
    _bio.dispose();
    _location.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (_bio.text.trim().isEmpty && _location.text.trim().isEmpty) {
      widget.onNext();
      return;
    }
    setState(() => _saving = true);
    final services = NexoraScope.of(context);
    try {
      await services.profiles.updateOwn(
        bio: _bio.text.trim(),
        locationText: _location.text.trim(),
      );
      await services.session.refreshProfile();
    } catch (error) {
      // Non-blocking: onboarding must not become a wall somebody cannot get past. The bio can be added
      // later from the profile screen, and the error is still reported.
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
    if (mounted) {
      setState(() => _saving = false);
      widget.onNext();
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final config = NexoraScope.of(context).config.config;
    final me = NexoraScope.of(context).session.me;

    return Padding(
      padding: const EdgeInsets.all(Space.x24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: Space.x16),
          Text(l10n.onboardingProfileTitle, style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: Space.x8),
          Text(
            l10n.onboardingProfileBody,
            style: TextStyle(color: colors.textMuted, height: 1.45),
          ),
          const SizedBox(height: Space.x24),
          if (me != null)
            Row(
              children: [
                Avatar(label: me.title, seed: me.userId, size: 52),
                const SizedBox(width: Space.x12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(me.title, style: const TextStyle(fontWeight: FontWeight.w600)),
                      if (me.handle != null)
                        Text('@${me.handle}',
                            style: TextStyle(color: colors.textMuted, fontSize: 12)),
                    ],
                  ),
                ),
              ],
            ),
          const SizedBox(height: Space.x20),
          TextField(
            controller: _bio,
            maxLines: 3,
            maxLength: config.bioMaxChars,
            enabled: !_saving,
            textCapitalization: TextCapitalization.sentences,
            decoration: InputDecoration(labelText: l10n.editProfileBio, alignLabelWithHint: true),
          ),
          const SizedBox(height: Space.x12),
          TextField(
            controller: _location,
            maxLength: 100,
            enabled: !_saving,
            decoration: InputDecoration(labelText: l10n.editProfileLocation, counterText: ''),
          ),
          const Spacer(),
          FilledButton(
            onPressed: _saving ? null : _save,
            child: _saving
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                  )
                : Text(l10n.actionNext),
          ),
        ],
      ),
    );
  }
}

class _PeopleStep extends StatefulWidget {
  const _PeopleStep({required this.onNext});

  final VoidCallback onNext;

  @override
  State<_PeopleStep> createState() => _PeopleStepState();
}

class _PeopleStepState extends State<_PeopleStep> {
  List<Recommendation> _people = const [];
  Map<String, UserSummary> _profiles = const {};
  List<Community> _communities = const [];
  final _followed = <String>{};
  final _joined = <String>{};
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final services = NexoraScope.of(context);
    final people = await services.discovery.people(limit: 12).catchError((_) => <Recommendation>[]);
    final profiles = people.isEmpty
        ? <String, UserSummary>{}
        : await services.profiles.summaries(people.map((r) => r.candidateId));
    final communities = await services.communities
        .discover(limit: 6)
        .then((page) => page.items)
        .catchError((_) => <Community>[]);

    if (!mounted) return;
    setState(() {
      _people = people;
      _profiles = profiles;
      _communities = communities;
      _loading = false;
    });
  }

  Future<void> _follow(Recommendation recommendation) async {
    final services = NexoraScope.of(context);
    setState(() => _followed.add(recommendation.candidateId));
    try {
      await services.social.follow(recommendation.candidateId);
      services.analytics.record('follow_created', properties: {
        'targetUserId': recommendation.candidateId,
        'source': 'onboarding',
      });
      await services.discovery.acceptRecommendation(
        domain: recommendation.domain,
        candidateId: recommendation.candidateId,
      );
    } catch (error) {
      if (!mounted) return;
      setState(() => _followed.remove(recommendation.candidateId));
      showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _join(Community community) async {
    final services = NexoraScope.of(context);
    setState(() => _joined.add(community.id));
    try {
      await services.communities.join(community.id);
    } catch (error) {
      if (!mounted) return;
      setState(() => _joined.remove(community.id));
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final hasSuggestions = _people.isNotEmpty || _communities.isNotEmpty;

    return Column(
      children: [
        Padding(
          padding: const EdgeInsetsDirectional.fromSTEB(Space.x24, Space.x16, Space.x24, 0),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(l10n.onboardingPeopleTitle, style: Theme.of(context).textTheme.titleLarge),
              const SizedBox(height: Space.x8),
              Text(
                l10n.onboardingPeopleBody,
                style: TextStyle(color: colors.textMuted, height: 1.45),
              ),
            ],
          ),
        ),
        Expanded(
          child: _loading
              ? const LoadingState()
              : !hasSuggestions
                  ? EmptyStateView(
                      title: l10n.onboardingNothingToSuggest,
                      message: l10n.onboardingNothingToSuggestBody,
                      icon: Icons.person_search_outlined,
                    )
                  : ListView(
                      padding: const EdgeInsets.symmetric(vertical: Space.x16),
                      children: [
                        for (final recommendation in _people)
                          if (_profiles[recommendation.candidateId] != null)
                            ListTile(
                              leading: Avatar(
                                label: _profiles[recommendation.candidateId]!.title,
                                seed: recommendation.candidateId,
                              ),
                              title: Text(
                                _profiles[recommendation.candidateId]!.title,
                                style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
                              ),
                              subtitle: Text(
                                recommendation.reason ?? l10n.discoverSuggested,
                                style: TextStyle(color: colors.textMuted, fontSize: 12),
                              ),
                              trailing: _followed.contains(recommendation.candidateId)
                                  ? Icon(Icons.check, color: colors.success)
                                  : OutlinedButton(
                                      onPressed: () => _follow(recommendation),
                                      style: OutlinedButton.styleFrom(
                                        minimumSize: const Size(0, 32),
                                        padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                                        textStyle: const TextStyle(fontSize: 13),
                                      ),
                                      child: Text(l10n.actionFollow),
                                    ),
                            ),
                        if (_communities.isNotEmpty) ...[
                          Padding(
                            padding: const EdgeInsetsDirectional.fromSTEB(
                                Space.x16, Space.x20, Space.x16, Space.x8),
                            child: Text(
                              l10n.onboardingCommunitiesTitle,
                              style: const TextStyle(fontWeight: FontWeight.w600),
                            ),
                          ),
                          for (final community in _communities)
                            ListTile(
                              leading: Container(
                                width: 40,
                                height: 40,
                                alignment: Alignment.center,
                                decoration: BoxDecoration(
                                    color: colors.surfaceSunken, shape: BoxShape.circle),
                                child: Icon(Icons.groups_outlined,
                                    size: 19, color: colors.textMuted),
                              ),
                              title: Text(
                                community.name,
                                style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
                              ),
                              subtitle: Text(
                                '${community.memberCount} members',
                                style: TextStyle(color: colors.textMuted, fontSize: 12),
                              ),
                              trailing: _joined.contains(community.id)
                                  ? Icon(Icons.check, color: colors.success)
                                  : OutlinedButton(
                                      onPressed: () => _join(community),
                                      style: OutlinedButton.styleFrom(
                                        minimumSize: const Size(0, 32),
                                        padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                                        textStyle: const TextStyle(fontSize: 13),
                                      ),
                                      child: Text(l10n.actionJoin),
                                    ),
                            ),
                        ],
                      ],
                    ),
        ),
        SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(Space.x24),
            child: SizedBox(
              width: double.infinity,
              child: FilledButton(onPressed: widget.onNext, child: Text(l10n.actionNext)),
            ),
          ),
        ),
      ],
    );
  }
}

class _PrivacyStep extends StatefulWidget {
  const _PrivacyStep({required this.onDone});

  final VoidCallback onDone;

  @override
  State<_PrivacyStep> createState() => _PrivacyStepState();
}

class _PrivacyStepState extends State<_PrivacyStep> {
  Audience _audience = Audience.public;
  bool _saving = false;

  Future<void> _save() async {
    setState(() => _saving = true);
    try {
      // A real write. This is the setting that decides who sees everything the user posts from now on, so
      // collecting the answer and not applying it would be the most consequential kind of decorative step.
      await NexoraScope.of(context).account.updatePrivacy({
        'privacy.posts.default_audience': _audience.wire,
      });
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
    if (mounted) {
      setState(() => _saving = false);
      widget.onDone();
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    return Padding(
      padding: const EdgeInsets.all(Space.x24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: Space.x16),
          Text(l10n.onboardingPrivacyTitle, style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: Space.x8),
          Text(
            l10n.onboardingPrivacyBody,
            style: TextStyle(color: colors.textMuted, height: 1.45),
          ),
          const SizedBox(height: Space.x20),
          RadioGroup<Audience>(
            groupValue: _audience,
            onChanged: (next) {
              if (_saving) return;
              setState(() => _audience = next ?? _audience);
            },
            child: Column(
              children: [
                for (final value in const [Audience.public, Audience.followers, Audience.friends])
                  RadioListTile<Audience>(
                    value: value,
                    title: Text(audienceLabelOf(l10n, value.wire)),
                    subtitle: Text(audienceDescriptionOf(l10n, value)),
                    contentPadding: EdgeInsets.zero,
                  ),
              ],
            ),
          ),
          const Spacer(),
          Text(
            l10n.onboardingDoneBody,
            textAlign: TextAlign.center,
            style: TextStyle(color: colors.textSubtle, fontSize: 12),
          ),
          const SizedBox(height: Space.x12),
          FilledButton(
            onPressed: _saving ? null : _save,
            child: _saving
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                  )
                : Text(l10n.actionDone),
          ),
        ],
      ),
    );
  }
}

/// A "Not now" under a step's primary button: every step can be left without doing it.
class _NotNow extends StatelessWidget {
  const _NotNow({required this.onPressed});

  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) => TextButton(
        onPressed: onPressed,
        style: TextButton.styleFrom(minimumSize: const Size.fromHeight(48)),
        child: Text(L10n.of(context).onboardingNotNow),
      );
}

/// A profile photo: pick, upload straight to storage, then `PATCH /users/me/profile {avatarMediaId}`.
///
/// Next is only offered once the photo has actually been set, and "Not now" is always there. A failed
/// upload keeps the chosen image on screen with a retry, rather than silently moving on without it.
class _PhotoStep extends StatefulWidget {
  const _PhotoStep({required this.onNext});

  final VoidCallback onNext;

  @override
  State<_PhotoStep> createState() => _PhotoStepState();
}

class _PhotoStepState extends State<_PhotoStep> {
  Uint8List? _bytes;
  String _contentType = 'image/jpeg';
  UploadPhase? _phase;
  double _fraction = 0;
  String? _error;
  bool _applied = false;
  StreamSubscription<UploadProgress>? _upload;

  bool get _busy => _phase != null && _error == null && !_applied;

  @override
  void dispose() {
    _upload?.cancel();
    super.dispose();
  }

  Future<void> _choose() async {
    final l10n = L10n.of(context);
    final config = NexoraScope.of(context).config.config;
    final XFile? file;
    try {
      // Resized on pick: an avatar is shown at 52 dp, and a 12-megapixel original is the upload budget
      // spent on pixels nobody will see. Re-encoding to JPEG is fine for a still profile photo.
      file = await ImagePicker().pickImage(source: ImageSource.gallery, maxWidth: 1024, maxHeight: 1024);
    } catch (_) {
      if (mounted) showMessage(context, l10n.composerCantOpenPhotos, isError: true);
      return;
    }
    if (file == null || !mounted) return;
    final bytes = await file.readAsBytes();
    if (!mounted) return;
    final type = file.mimeType ?? 'image/jpeg';
    if (!config.allowedImageTypes.contains(type)) {
      showMessage(context, l10n.composerUnsupportedType, isError: true);
      return;
    }
    if (bytes.length > config.maxImageBytes) {
      showMessage(context, l10n.composerImageTooLarge((config.maxImageBytes / (1024 * 1024)).round()),
          isError: true);
      return;
    }
    setState(() {
      _bytes = bytes;
      _contentType = type;
      _applied = false;
    });
    _start();
  }

  void _start() {
    final bytes = _bytes;
    if (bytes == null) return;
    final services = NexoraScope.of(context);
    _upload?.cancel();
    setState(() {
      _phase = UploadPhase.requestingTicket;
      _fraction = 0;
      _error = null;
    });
    var applying = false;
    _upload = services.media.upload(bytes: bytes, contentType: _contentType).listen((progress) async {
      if (!mounted) return;
      setState(() {
        _phase = progress.phase;
        _fraction = progress.fraction;
        _error = progress.phase == UploadPhase.failed ? (progress.error ?? '') : null;
      });
      final uploaded = progress.phase == UploadPhase.processing || progress.phase == UploadPhase.ready;
      final assetId = progress.assetId;
      if (!uploaded || assetId == null || applying) return;
      applying = true;
      try {
        await services.profiles.updateOwn(avatarMediaId: assetId);
        await services.session.refreshProfile();
        if (mounted) setState(() => _applied = true);
      } catch (error) {
        if (mounted) setState(() => _error = describeError(error));
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final me = NexoraScope.of(context).session.me;
    final bytes = _bytes;
    final phase = _phase;

    return Padding(
      padding: const EdgeInsets.all(Space.x24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: Space.x16),
          Text(l10n.onboardingPhotoTitle, style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: Space.x8),
          Text(l10n.onboardingPhotoBody, style: TextStyle(color: colors.textMuted, height: 1.45)),
          const SizedBox(height: Space.x32),
          Center(
            child: Semantics(
              image: true,
              label: bytes == null ? l10n.onboardingPhotoNone : l10n.onboardingPhotoChosen,
              child: bytes == null
                  ? Avatar(label: me?.title ?? '', seed: me?.userId, size: 112)
                  : ClipOval(
                      child: Image.memory(bytes, width: 112, height: 112, fit: BoxFit.cover),
                    ),
            ),
          ),
          const SizedBox(height: Space.x16),
          if (phase != null && !_applied)
            UploadProgressRow(
              label: _error != null
                  ? l10n.composerUploadFailed
                  : phase == UploadPhase.processing || phase == UploadPhase.ready
                      ? l10n.onboardingPhotoApplying
                      : l10n.composerUploading,
              fraction: _fraction,
              error: _error == null ? null : (_error!.isEmpty ? l10n.composerUploadFailed : _error),
              onRetry: _error != null ? _start : null,
            )
          else if (_applied)
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Icon(Icons.check_circle_outline, color: colors.success, size: 18),
                const SizedBox(width: Space.x6),
                Text(l10n.onboardingPhotoSet, style: TextStyle(color: colors.success)),
              ],
            ),
          const Spacer(),
          if (_applied)
            FilledButton(onPressed: widget.onNext, child: Text(l10n.actionNext))
          else
            FilledButton.icon(
              onPressed: _busy ? null : _choose,
              icon: const Icon(Icons.photo_library_outlined),
              label: Text(bytes == null ? l10n.onboardingPhotoChoose : l10n.onboardingPhotoChooseAnother),
            ),
          if (!_applied) _NotNow(onPressed: widget.onNext),
        ],
      ),
    );
  }
}

/// Notifications: what Nexora will send, the choice of which, and only *then* the OS permission prompt.
///
/// The order is the point. A cold iOS prompt at first launch is the one most people refuse, and a refusal
/// cannot be asked again — so the prompt only appears after the person has read what it is for and tapped
/// "Turn on", and never on "Not now". The category switches are real preference writes, and the server's
/// `pushAvailable` decides whether push is mentioned at all.
class _NotificationsStep extends StatefulWidget {
  const _NotificationsStep({required this.onNext});

  final VoidCallback onNext;

  @override
  State<_NotificationsStep> createState() => _NotificationsStepState();
}

/// The categories offered here — the ones people most often want on their lock screen. Everything else
/// is in Settings → Notifications with its server default.
const _onboardingCategories = ['MESSAGE', 'REPLY', 'MENTION', 'FOLLOW'];

class _NotificationsStepState extends State<_NotificationsStep> {
  NotificationPreferences? _preferences;
  final Map<String, bool> _choices = {};
  bool _working = false;
  bool _loaded = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final preferences = await NexoraScope.of(context).account.notificationPreferences();
      if (!mounted) return;
      setState(() {
        _preferences = preferences;
        for (final category in preferences.categories) {
          if (_onboardingCategories.contains(category.category)) {
            _choices[category.category] = category.push || category.inApp;
          }
        }
        _loaded = true;
      });
    } catch (_) {
      // Without preferences the step still explains and can still ask for permission.
      if (mounted) setState(() => _loaded = true);
    }
  }

  bool get _pushPossible => Environment.pushConfigured && (_preferences?.pushAvailable ?? true);

  Future<void> _turnOn() async {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    setState(() => _working = true);
    final preferences = _preferences;
    try {
      if (preferences != null && _choices.isNotEmpty) {
        await services.account.updateNotificationPreferences(categories: {
          for (final category in preferences.categories)
            if (_choices.containsKey(category.category))
              category.category: {
                'inApp': _choices[category.category]!,
                'push': _pushPossible && _choices[category.category]!,
                'email': category.email,
              },
        });
      }
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
    // Only now, after the explanation and an explicit tap, may the OS dialog appear.
    final granted = _pushPossible ? await services.push.register(prompt: true) : false;
    if (!mounted) return;
    setState(() => _working = false);
    if (_pushPossible) {
      showMessage(context, granted ? l10n.onboardingNotificationsOn : l10n.onboardingNotificationsDeclined);
    }
    widget.onNext();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Padding(
      padding: const EdgeInsets.all(Space.x24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: Space.x16),
          Text(l10n.onboardingNotificationsTitle, style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: Space.x8),
          Text(
            _pushPossible ? l10n.onboardingNotificationsBody : l10n.onboardingNotificationsInAppOnly,
            style: TextStyle(color: colors.textMuted, height: 1.45),
          ),
          const SizedBox(height: Space.x16),
          Expanded(
            child: !_loaded
                ? const LoadingState()
                : ListView(
                    children: [
                      for (final entry in _choices.entries)
                        SwitchListTile(
                          value: entry.value,
                          contentPadding: EdgeInsets.zero,
                          title: Text(notificationCategoryLabel(l10n, entry.key)),
                          onChanged: _working
                              ? null
                              : (value) => setState(() => _choices[entry.key] = value),
                        ),
                      if (_pushPossible)
                        Padding(
                          padding: const EdgeInsetsDirectional.only(top: Space.x12),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Icon(Icons.info_outline, size: 16, color: colors.textSubtle),
                              const SizedBox(width: Space.x8),
                              Expanded(
                                child: Text(
                                  l10n.onboardingNotificationsPromptNext,
                                  style: TextStyle(color: colors.textSubtle, fontSize: 12, height: 1.4),
                                ),
                              ),
                            ],
                          ),
                        ),
                    ],
                  ),
          ),
          FilledButton(
            onPressed: _working ? null : _turnOn,
            child: _working
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                  )
                : Text(_pushPossible ? l10n.onboardingNotificationsTurnOn : l10n.actionNext),
          ),
          _NotNow(onPressed: _working ? null : widget.onNext),
        ],
      ),
    );
  }
}
