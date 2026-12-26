import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/page_profile.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/page_contact_rules.dart';
import '../../widgets/states.dart';

/// Opens the contact-and-button editor for [page] and resolves to the server's copy after a save, or null.
///
/// Admins only — [PageProfile.canEdit] — which the caller checks and the server enforces.
Future<PageProfile?> showPageContactEditor(BuildContext context,PageProfile page,
    {bool Function()? scopeCurrent,ValueListenable<bool>? scopeRetired}) =>
    Navigator.of(context).push<PageProfile>(
      MaterialPageRoute(
        fullscreenDialog: true,
        builder: (_) => PageContactEditor(page:page,scopeCurrent:scopeCurrent,scopeRetired:scopeRetired),
      ),
    );

/// A page's contact details and call-to-action button (`PATCH /pages/{id}`).
///
/// Only what changed is sent: the PATCH reads `null` as "unchanged" and `""` as "clear". The contact fields
/// are applied before the button on the server, so setting a phone number and a **Call** button in one save
/// works.
///
/// Every rule is checked here first with [PageContactRules] — the same rules, in the same words — and the
/// server's field codes are mapped back onto the fields, so a refusal lands next to what caused it rather than
/// in a snackbar.
class PageContactEditor extends StatefulWidget {
  const PageContactEditor({super.key,required this.page,this.scopeCurrent,this.scopeRetired});

  final PageProfile page;
  final bool Function()? scopeCurrent;
  final ValueListenable<bool>? scopeRetired;

  @override
  State<PageContactEditor> createState() => _PageContactEditorState();
}

class _PageContactEditorState extends State<PageContactEditor> {
  final _formKey = GlobalKey<FormState>();
  late final _phone = TextEditingController(text: widget.page.contactPhone ?? '');
  late final _email = TextEditingController(text: widget.page.contactEmail ?? '');
  late final _address = TextEditingController(text: widget.page.contactAddress ?? '');
  late final _website = TextEditingController(text: widget.page.websiteUrl ?? '');
  late final _ctaUrl = TextEditingController(text: widget.page.ctaUrl ?? '');

  /// Empty string for "no button".
  late String _ctaType = PageContactRules.ctaTypes.contains(widget.page.ctaType) ? widget.page.ctaType! : '';

  /// The server's field codes from the last refused save, shown until that field is edited.
  final Map<String, String> _serverErrors = {};
  bool _saving=false,_retired=false;
  bool get _current=>mounted && !_retired && (widget.scopeCurrent?.call()??true);

  @override
  void initState() {
    super.initState();
    widget.scopeRetired?.addListener(_retire);
  }

  void _retire() {
    if(!mounted || _retired) return;
    _retired=true;
    _phone.clear();_email.clear();_address.clear();_website.clear();_ctaUrl.clear();
    setState((){});
  }

  @override
  void dispose() {
    widget.scopeRetired?.removeListener(_retire);
    _phone.dispose();
    _email.dispose();
    _address.dispose();
    _website.dispose();
    _ctaUrl.dispose();
    super.dispose();
  }

  /// A server field code in this form's own words.
  String _messageFor(L10n l10n, String field, String code) => switch ((field, code)) {
        ('contactPhone', _) => l10n.pageEditPhoneInvalid,
        ('contactEmail', _) => l10n.pageEditEmailInvalid,
        ('contactAddress', _) => l10n.pageEditAddressTooLong(PageContactRules.addressMax),
        ('websiteUrl', _) => l10n.pageEditWebsiteInvalid,
        ('ctaUrl', 'REQUIRED') => l10n.pageEditCtaUrlRequired,
        ('ctaUrl', _) => l10n.pageEditCtaUrlInvalid,
        ('ctaType', 'NEEDS_CONTACT_PHONE') => l10n.pageEditCtaNeedsPhone,
        ('ctaType', 'NEEDS_CONTACT_EMAIL') => l10n.pageEditCtaNeedsEmail,
        ('ctaType', _) => l10n.pageEditCtaUnsupported,
        _ => l10n.pageEditCtaUnsupported,
      };

  String? _server(L10n l10n, String field) {
    final code = _serverErrors[field];
    return code == null ? null : _messageFor(l10n, field, code);
  }

  void _clearServer(String field) {
    if (_serverErrors.remove(field) != null) setState(() {});
  }

  Future<void> _save() async {
    if(!_current || _saving) return;
    final l10n = L10n.of(context);
    setState(() => _serverErrors.clear());
    if (!(_formKey.currentState?.validate() ?? false)) return;
    final page = widget.page;
    final changes = <String, Object?>{};
    void field(String key, TextEditingController controller, String? original) {
      final value = controller.text.trim();
      if (value != (original ?? '').trim()) changes[key] = value;
    }

    field('contactPhone', _phone, page.contactPhone);
    field('contactEmail', _email, page.contactEmail);
    field('contactAddress', _address, page.contactAddress);
    field('websiteUrl', _website, page.websiteUrl);
    final url = PageContactRules.needsUrl(_ctaType) ? _ctaUrl.text.trim() : '';
    final originalType = page.ctaType ?? '';
    final originalUrl = (page.ctaUrl ?? '').trim();
    if (_ctaType != originalType || (_ctaType.isNotEmpty && url != originalUrl)) {
      // The type and link travel together: the server applies them as one call to action.
      changes['ctaType'] = _ctaType;
      if (_ctaType.isNotEmpty && PageContactRules.needsUrl(_ctaType)) changes['ctaUrl'] = url;
    }
    if (changes.isEmpty) {
      Navigator.of(context).pop();
      return;
    }
    setState(() => _saving = true);
    try {
      final updated = await NexoraScope.of(context).pages.update(page.id, changes);
      if (!mounted || !_current) return;
      showMessage(context, l10n.pageEditSaved);
      Navigator.of(context).pop(updated);
    } catch (error) {
      if (!mounted || !_current) return;
      setState(() => _saving = false);
      if (error is ApiException) {
        for (final name in const ['contactPhone', 'contactEmail', 'contactAddress', 'websiteUrl', 'ctaType', 'ctaUrl']) {
          final code = error.fieldCode(name);
          if (code != null) _serverErrors[name] = code;
        }
        if (_serverErrors.isNotEmpty) {
          setState(() {});
          _formKey.currentState?.validate();
          return;
        }
      }
      showMessage(context, describeError(error), isError: true);
    }
  }

  String _ctaLabel(L10n l10n, String type) => pageCtaLabel(l10n, type);

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    if(!_current) {
      return Scaffold(appBar:AppBar(title:Text(l10n.pageEditAction)),body:EmptyStateView(
          title:l10n.pageDetailUnavailableTitle,message:l10n.deleteAccountScreenSessionChanged,icon:Icons.flag_outlined));
    }
    final colors = context.colors;
    final needsUrl = _ctaType.isNotEmpty && PageContactRules.needsUrl(_ctaType);
    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.pageEditTitle),
        actions: [
          Padding(
            padding: const EdgeInsets.all(Space.x8),
            child: FilledButton(
              key: const Key('page-edit-save'),
              style: FilledButton.styleFrom(minimumSize:const Size(64,40)),
              onPressed: _saving ? null : _save,
              child: _saving
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                    )
                  : Text(l10n.actionSave),
            ),
          ),
        ],
      ),
      body: Form(
        key: _formKey,
        child: ListView(
          padding: const EdgeInsets.all(Space.x16),
          children: [
            Semantics(
              header: true,
              child: Text(l10n.pageDetailContact,
                  style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600)),
            ),
            const SizedBox(height: Space.x8),
            TextFormField(
              key: const Key('page-edit-phone'),
              controller: _phone,
              enabled: !_saving,
              keyboardType: TextInputType.phone,
              maxLength: PageContactRules.phoneMax,
              onChanged: (_) => _clearServer('contactPhone'),
              decoration: InputDecoration(
                labelText: l10n.pageEditPhone,
                helperText: l10n.pageEditPhoneHelper,
                counterText: '',
              ),
              validator: (value) {
                final server = _server(l10n, 'contactPhone');
                if (server != null) return server;
                final text = value?.trim() ?? '';
                if (text.isEmpty) return null;
                return PageContactRules.isValidPhone(text) ? null : l10n.pageEditPhoneInvalid;
              },
            ),
            const SizedBox(height: Space.x12),
            TextFormField(
              key: const Key('page-edit-email'),
              controller: _email,
              enabled: !_saving,
              keyboardType: TextInputType.emailAddress,
              maxLength: PageContactRules.emailMax,
              onChanged: (_) => _clearServer('contactEmail'),
              decoration: InputDecoration(labelText: l10n.pageEditEmail, counterText: ''),
              validator: (value) {
                final server = _server(l10n, 'contactEmail');
                if (server != null) return server;
                final text = value?.trim() ?? '';
                if (text.isEmpty) return null;
                return PageContactRules.isValidEmail(text) ? null : l10n.pageEditEmailInvalid;
              },
            ),
            const SizedBox(height: Space.x12),
            TextFormField(
              key: const Key('page-edit-address'),
              controller: _address,
              enabled: !_saving,
              minLines: 1,
              maxLines: 3,
              maxLength: PageContactRules.addressMax,
              textCapitalization: TextCapitalization.words,
              onChanged: (_) => _clearServer('contactAddress'),
              decoration: InputDecoration(labelText: l10n.pageEditAddress),
              validator: (value) {
                final server = _server(l10n, 'contactAddress');
                if (server != null) return server;
                return (value?.trim().length ?? 0) > PageContactRules.addressMax
                    ? l10n.pageEditAddressTooLong(PageContactRules.addressMax)
                    : null;
              },
            ),
            const SizedBox(height: Space.x12),
            TextFormField(
              key: const Key('page-edit-website'),
              controller: _website,
              enabled: !_saving,
              keyboardType: TextInputType.url,
              maxLength: PageContactRules.urlMax,
              onChanged: (_) => _clearServer('websiteUrl'),
              decoration: InputDecoration(labelText: l10n.pageEditWebsite, counterText: ''),
              validator: (value) {
                final server = _server(l10n, 'websiteUrl');
                if (server != null) return server;
                final text = value?.trim() ?? '';
                if (text.isEmpty) return null;
                return PageContactRules.isValidWebsiteUrl(text) ? null : l10n.pageEditWebsiteInvalid;
              },
            ),
            const Divider(height: Space.x32),
            Semantics(
              header: true,
              child: Text(l10n.pageEditCtaSection,
                  style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600)),
            ),
            const SizedBox(height: Space.x4),
            Text(
              l10n.pageEditCtaSectionBody,
              style: TextStyle(color: colors.textMuted, fontSize: 12, height: 1.4),
            ),
            const SizedBox(height: Space.x12),
            DropdownButtonFormField<String>(
              key: const Key('page-edit-cta-type'),
              initialValue: _ctaType,
              isExpanded: true,
              decoration: InputDecoration(labelText: l10n.pageEditCtaType),
              items: [
                DropdownMenuItem(value: '', child: Text(l10n.pageEditCtaNone)),
                for (final type in PageContactRules.ctaTypes)
                  DropdownMenuItem(value: type, child: Text(_ctaLabel(l10n, type))),
              ],
              onChanged: _saving
                  ? null
                  : (value) => setState(() {
                        _ctaType = value ?? '';
                        _serverErrors
                          ..remove('ctaType')
                          ..remove('ctaUrl');
                      }),
              validator: (value) {
                final server = _server(l10n, 'ctaType');
                if (server != null) return server;
                // Mirrors NEEDS_CONTACT_PHONE / NEEDS_CONTACT_EMAIL: a Call or Email button with nothing to
                // call or write to would be a button that goes nowhere.
                if (value == 'CALL' && _phone.text.trim().isEmpty) return l10n.pageEditCtaNeedsPhone;
                if (value == 'EMAIL' && _email.text.trim().isEmpty) return l10n.pageEditCtaNeedsEmail;
                return null;
              },
            ),
            if (needsUrl) ...[
              const SizedBox(height: Space.x12),
              TextFormField(
                key: const Key('page-edit-cta-url'),
                controller: _ctaUrl,
                enabled: !_saving,
                keyboardType: TextInputType.url,
                maxLength: PageContactRules.urlMax,
                onChanged: (_) => _clearServer('ctaUrl'),
                decoration: InputDecoration(
                  labelText: l10n.pageEditCtaUrl,
                  helperText: l10n.pageEditCtaUrlHelper,
                  counterText: '',
                ),
                validator: (value) {
                  final server = _server(l10n, 'ctaUrl');
                  if (server != null) return server;
                  final text = value?.trim() ?? '';
                  if (text.isEmpty) return l10n.pageEditCtaUrlRequired;
                  return PageContactRules.isValidCtaUrl(text) ? null : l10n.pageEditCtaUrlInvalid;
                },
              ),
            ] else if (_ctaType == 'CALL' || _ctaType == 'EMAIL') ...[
              const SizedBox(height: Space.x8),
              Text(
                _ctaType == 'CALL' ? l10n.pageEditCtaUsesPhone : l10n.pageEditCtaUsesEmail,
                style: TextStyle(color: colors.textMuted, fontSize: 12, height: 1.4),
              ),
            ],
            const SizedBox(height: Space.x32),
          ],
        ),
      ),
    );
  }
}

/// The localised text of a call-to-action button. The server sends the type; the words are the client's.
String pageCtaLabel(L10n l10n, String type) => switch (type) {
      'LEARN_MORE' => l10n.pageCtaLearnMore,
      'SHOP_NOW' => l10n.pageCtaShopNow,
      'SIGN_UP' => l10n.pageCtaSignUp,
      'CONTACT_US' => l10n.pageCtaContactUs,
      'BOOK_NOW' => l10n.pageCtaBookNow,
      'DOWNLOAD' => l10n.pageCtaDownload,
      'WATCH_VIDEO' => l10n.pageCtaWatchVideo,
      'CALL' => l10n.pageCtaCall,
      'EMAIL' => l10n.pageCtaEmail,
      _ => l10n.pageCtaLearnMore,
    };
