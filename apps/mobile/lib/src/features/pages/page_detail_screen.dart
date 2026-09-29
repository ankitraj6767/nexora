import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';

import '../../core/system_share.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/page_profile.dart';
import '../../models/post.dart';
import '../../services/services.dart';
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
/// details and follow button must not disappear because its posts did not load. An empty result here is
/// meaningful rather than ambiguous — `GET /posts/page/{id}` answers 404 for a draft, unpublished or deleted
/// page, so reaching an empty list means the page has genuinely published nothing.
class PageDetailScreen extends StatefulWidget {
  const PageDetailScreen({super.key, required this.pageId});

  final String pageId;

  @override
  State<PageDetailScreen> createState() => _PageDetailScreenState();
}

class _PageDetailScreenState extends State<PageDetailScreen> {
  PageProfile? _page;
  Object? _error;
  bool _loading = true;
  bool _busy = false;

  List<Post> _posts = const [];

  /// Null while the timeline has not been attempted or has succeeded.
  ///
  /// Held separately from [_error] so a failed timeline degrades to a message inside the Posts section
  /// while the rest of the page still renders. Conflating the two would let a transient read take down the
  /// follow button.
  Object? _postsError;
  bool _postsLoading = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final page = await NexoraScope.of(context).pages.byId(widget.pageId);
      if (!mounted) return;
      setState(() {
        _page = page;
        _loading = false;
      });
      await _loadPosts();
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  /// Loads the page's posts.
  ///
  /// Runs after the page resolves rather than in parallel, because a 404 on the page makes the timeline
  /// read pointless — and firing both would produce two 404s for one missing page, the second of which
  /// would look like a second failure in the log.
  Future<void> _loadPosts() async {
    setState(() {
      _postsLoading = true;
      _postsError = null;
    });
    try {
      final posts = await NexoraScope.of(context).posts.byPage(widget.pageId);
      if (!mounted) return;
      setState(() {
        _posts = posts;
        _postsLoading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _postsError = error;
        _postsLoading = false;
      });
    }
  }

  /// Opens the composer already set to publish as this page.
  ///
  /// Only reachable when the server said [PageProfile.canPublish], which is role and page state together —
  /// so this never opens a composer whose submit would be refused.
  Future<void> _composeAsPage() async {
    final page = _page;
    if (page == null) return;
    await context.push(
      '/compose?pageId=${Uri.encodeComponent(page.id)}',
      extra: <String, dynamic>{'authorPageId': page.id, 'authorPageName': page.name},
    );
    if (mounted) await _loadPosts();
  }

  Future<void> _toggleFollow() async {
    final page = _page;
    if (page == null) return;
    setState(() => _busy = true);
    final services = NexoraScope.of(context);
    try {
      if (page.viewerFollows) {
        await services.pages.unfollow(page.id);
      } else {
        await services.pages.follow(page.id);
      }
      await _load();
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _publish() async {
    final page = _page;
    if (page == null) return;
    final l10n = L10n.of(context);
    setState(() => _busy = true);
    try {
      await NexoraScope.of(context).pages.setState(page.id, 'PUBLISHED');
      await _load();
      if (mounted) showMessage(context, l10n.pageDetailPublished);
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _requestVerification() async {
    final l10n = L10n.of(context);
    final controller = TextEditingController();
    final submitted = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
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
              controller: controller,
              autofocus: true,
              keyboardType: TextInputType.url,
              decoration: InputDecoration(labelText: l10n.pageDetailVerificationLink),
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
            child: Text(l10n.actionSend),
          ),
        ],
      ),
    );
    final evidence = controller.text.trim();
    controller.dispose();
    if (submitted != true || !mounted) return;

    try {
      await NexoraScope.of(context)
          .pages
          .requestVerification(widget.pageId, evidenceUrl: evidence.isEmpty ? null : evidence);
      if (mounted) {
        // Honest about what happens next: verification is decided by Trust & Safety on a permission no
        // product role holds, so this only ever asks.
        showMessage(context, l10n.pageDetailVerificationSent);
      }
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _editContact() async {
    final page = _page;
    if (page == null) return;
    final updated = await showPageContactEditor(context, page);
    if (updated != null && mounted) setState(() => _page = updated);
  }

  /// The call-to-action button.
  ///
  /// The button shows exactly where it goes — the page's own https link, phone number or email address — before
  /// anything is opened, which is the honest answer to a button that carries a page's name and badge onto
  /// somewhere else. Open hands it to the browser, dialler or mail app ([ExternalLinks], which refuses any other
  /// scheme); Copy stays as the secondary way through, and a link can also go to the system share sheet.
  Future<void> _openCta(PageProfile page, Uri target, BuildContext anchor) async {
    final l10n = L10n.of(context);
    final type = page.ctaType ?? '';
    final shown = switch (type) {
      'CALL' => page.contactPhone!.trim(),
      'EMAIL' => page.contactEmail!.trim(),
      _ => target.toString(),
    };
    final isLink = target.scheme == 'https';
    final origin = SystemShare.originOf(anchor);
    final action = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(Space.x16, Space.x16, Space.x16, Space.x8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(pageCtaLabel(l10n, type),
                      style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600)),
                  const SizedBox(height: Space.x4),
                  Text(
                    isLink ? l10n.pageCtaSheetLinkBody : l10n.pageCtaSheetContactBody,
                    style: TextStyle(color: context.colors.textMuted, fontSize: 13, height: 1.4),
                  ),
                  const SizedBox(height: Space.x8),
                  SelectableText(shown, style: const TextStyle(fontSize: 14)),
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
      ),
    );
    if (!mounted) return;
    switch (action) {
      case 'open':
        final opened = await ExternalLinks.open(target);
        if (!opened && mounted) showMessage(context, l10n.externalLinkFailed, isError: true);
      case 'copy':
        await Clipboard.setData(ClipboardData(text: shown));
        if (mounted) showMessage(context, isLink ? l10n.pageDetailLinkCopied : l10n.pageDetailCopied);
      case 'share':
        await SystemShare.shareUri(target, subject: page.name, origin: origin);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final page = _page;

    return Scaffold(
      appBar: AppBar(
        title: Text(page?.name ?? l10n.pagesTitle),
        actions: [
          if (page != null && page.canSeeInsights)
            IconButton(
              onPressed: () => context.push('/pages/${page.id}/insights'),
              icon: const Icon(Icons.insights_outlined),
              tooltip: l10n.pagesInsights,
            ),
          if (page != null && page.canEdit)
            IconButton(
              key: const Key('page-edit-contact'),
              onPressed: _busy ? null : _editContact,
              icon: const Icon(Icons.edit_outlined),
              tooltip: l10n.pageEditAction,
            ),
          if (page != null && page.isAdmin)
            IconButton(
              onPressed: () => context.push('/pages/${page.id}/roles'),
              icon: const Icon(Icons.admin_panel_settings_outlined),
              tooltip: l10n.pageRolesTitle,
            ),
        ],
      ),
      body: _loading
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
                          if (page.isDraft)
                            NoticeBanner(
                              message: l10n.pageDetailDraftNotice,
                              icon: Icons.edit_note,
                              tone: NoticeTone.warning,
                              onAction: page.canEdit && !_busy ? _publish : null,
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
                                      child: Icon(Icons.flag_outlined,
                                          size: 26, color: colors.textMuted),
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
                                                      fontSize: 18, fontWeight: FontWeight.w700),
                                                ),
                                              ),
                                              if (page.verified) ...[
                                                const SizedBox(width: Space.x6),
                                                Icon(Icons.verified,
                                                    size: 16, color: colors.accent),
                                              ],
                                            ],
                                          ),
                                          Text(
                                            [
                                              l10n.pageDetailFollowerCount(
                                                  page.followerCount,
                                                  compactCount(page.followerCount)),
                                              if (page.category != null) page.category!,
                                            ].join(' · '),
                                            style: TextStyle(
                                                color: colors.textMuted, fontSize: 12),
                                          ),
                                        ],
                                      ),
                                    ),
                                  ],
                                ),
                                if (page.description != null && page.description!.isNotEmpty) ...[
                                  const SizedBox(height: Space.x12),
                                  Text(page.description!,
                                      style: const TextStyle(fontSize: 14, height: 1.45)),
                                ],
                                const SizedBox(height: Space.x16),
                                Row(
                                  children: [
                                    Expanded(
                                      child: page.viewerFollows
                                          ? OutlinedButton(
                                              onPressed: _busy ? null : _toggleFollow,
                                              child: Text(l10n.actionFollowing),
                                            )
                                          : FilledButton(
                                              onPressed: _busy ? null : _toggleFollow,
                                              child: Text(l10n.actionFollow),
                                            ),
                                    ),
                                    if (page.hasCta) ...[
                                      const SizedBox(width: Space.x8),
                                      Expanded(
                                        child: Builder(
                                          builder: (anchor) => OutlinedButton.icon(
                                            key: const Key('page-cta'),
                                            onPressed: () =>
                                                _openCta(page, page.ctaTarget!, anchor),
                                            icon: Icon(
                                              switch (page.ctaType) {
                                                'CALL' => Icons.phone_outlined,
                                                'EMAIL' => Icons.mail_outline,
                                                _ => Icons.open_in_new,
                                              },
                                              size: 18,
                                            ),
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
                            SettingsSection(
                              key: const Key('page-contact-card'),
                              title: l10n.pageDetailContact,
                              children: [
                                if (_present(page.contactPhone))
                                  _ContactRow(
                                    icon: Icons.phone_outlined,
                                    value: page.contactPhone!.trim(),
                                    target: PageContactRules.isValidPhone(page.contactPhone!.trim())
                                        ? PageContactRules.telUri(page.contactPhone!)
                                        : null,
                                    label: l10n.pageContactPhoneLabel(page.contactPhone!.trim()),
                                  ),
                                if (_present(page.contactEmail))
                                  _ContactRow(
                                    icon: Icons.mail_outline,
                                    value: page.contactEmail!.trim(),
                                    target: PageContactRules.isValidEmail(page.contactEmail!.trim())
                                        ? PageContactRules.mailtoUri(page.contactEmail!)
                                        : null,
                                    label: l10n.pageContactEmailLabel(page.contactEmail!.trim()),
                                  ),
                                if (_present(page.contactAddress))
                                  _ContactRow(
                                    icon: Icons.place_outlined,
                                    value: page.contactAddress!.trim(),
                                    label: l10n.pageContactAddressLabel(page.contactAddress!.trim()),
                                  ),
                                if (_present(page.websiteUrl))
                                  _ContactRow(
                                    icon: Icons.link,
                                    value: page.websiteUrl!.trim(),
                                    target: ExternalLinks.webLink(page.websiteUrl),
                                    label: l10n.pageContactWebsiteLabel(page.websiteUrl!.trim()),
                                  ),
                              ],
                            ),
                          if (page.canEdit && !page.verified)
                            SettingsSection(
                              children: [
                                ListTile(
                                  onTap: _requestVerification,
                                  leading: const Icon(Icons.verified_outlined),
                                  title: Text(l10n.pageDetailRequestVerification),
                                  subtitle: Text(
                                    l10n.pageDetailVerificationSubtitle,
                                    style: TextStyle(color: colors.textMuted, fontSize: 12),
                                  ),
                                ),
                              ],
                            ),
                          if (page.canPublish)
                            SettingsSection(
                              children: [
                                ListTile(
                                  onTap: _busy ? null : _composeAsPage,
                                  leading: const Icon(Icons.edit_outlined),
                                  title: Text(l10n.pageDetailPostAsPage),
                                  subtitle: Text(
                                    l10n.pageDetailPostAsPageSubtitle,
                                    style: TextStyle(color: colors.textMuted, fontSize: 12),
                                  ),
                                ),
                              ],
                            ),
                          _PostsSection(
                            posts: _posts,
                            loading: _postsLoading,
                            error: _postsError,
                            onRetry: _loadPosts,
                            canPublish: page.canPublish,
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
/// Three distinct states rather than two, and the third is the one that matters: loading, failed, and
/// genuinely empty. A failed read says so and offers a retry; an empty page says the page has not posted.
/// Collapsing them would tell a reader that a brand has never posted when the truth was a dropped request.
class _PostsSection extends StatelessWidget {
  const _PostsSection({
    required this.posts,
    required this.loading,
    required this.error,
    required this.onRetry,
    required this.canPublish,
  });

  final List<Post> posts;
  final bool loading;
  final Object? error;
  final Future<void> Function() onRetry;

  /// Changes only the empty-state wording — a role holder is told they can post, a visitor is not invited
  /// to an action they cannot take.
  final bool canPublish;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    if (loading) {
      return SettingsSection(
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
      return SettingsSection(
        title: l10n.profilePosts,
        children: [
          ListTile(
            leading: Icon(Icons.cloud_off_outlined, color: colors.textMuted),
            title: Text(describeError(error!)),
            trailing: TextButton(onPressed: onRetry, child: Text(l10n.actionRetry)),
          ),
        ],
      );
    }

    if (posts.isEmpty) {
      return SettingsSection(
        title: l10n.profilePosts,
        children: [
          ListTile(
            leading: Icon(Icons.article_outlined, color: colors.textMuted),
            title: Text(l10n.pageDetailNoPostsTitle),
            subtitle: Text(
              canPublish
                  ? l10n.pageDetailNoPostsEditor
                  : l10n.pageDetailNoPostsVisitor,
              style: TextStyle(color: colors.textMuted, fontSize: 12),
            ),
          ),
        ],
      );
    }

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: Space.x16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const SizedBox(height: Space.x8),
          Text(l10n.profilePosts,
              style: TextStyle(
                  color: colors.textMuted, fontSize: 12, fontWeight: FontWeight.w600)),
          const SizedBox(height: Space.x8),
          // The same PostCard the feed uses, so a page post reacts, comments, saves and reports exactly
          // as any other post does. A bespoke read-only row here would be a second card to keep in step,
          // and the first thing it would lose is the report affordance.
          for (final post in posts)
            Padding(
              padding: const EdgeInsets.only(bottom: Space.x12),
              child: PostCard(post: post),
            ),
        ],
      ),
    );
  }
}

bool _present(String? value) => value != null && value.trim().isNotEmpty;

class _ContactRow extends StatelessWidget {
  const _ContactRow({required this.icon, required this.value, required this.label, this.target});

  final IconData icon;
  final String value;

  /// Where tapping the row goes (`tel:`, `mailto:` or a web link), or null for a detail with nowhere to open,
  /// such as a street address. Copy stays on every row either way.
  final Uri? target;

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
      onTap: link == null
          ? null
          : () async {
              final opened = await ExternalLinks.open(link);
              if (!opened && context.mounted) showMessage(context, l10n.externalLinkFailed, isError: true);
            },
      title: Semantics(
        label: label,
        hint: link == null ? null : l10n.externalLinkOpenHint,
        excludeSemantics: true,
        child: Text(
          value,
          style: TextStyle(fontSize: 13, color: link == null ? null : context.colors.accentText),
        ),
      ),
      trailing: IconButton(
        onPressed: () async {
          await Clipboard.setData(ClipboardData(text: value));
          if (context.mounted) showMessage(context, l10n.pageDetailCopied);
        },
        icon: const Icon(Icons.copy, size: 16),
        tooltip: l10n.pageDetailCopy,
      ),
    );
  }
}
