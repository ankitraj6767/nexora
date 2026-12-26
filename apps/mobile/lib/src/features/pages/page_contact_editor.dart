import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/page_profile.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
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
  GlobalKey<FormState> _formKey=GlobalKey<FormState>();
  final _phone=TextEditingController(),_email=TextEditingController(),_address=TextEditingController(),
      _website=TextEditingController(),_ctaUrl=TextEditingController();
  String _ctaType='';
  bool _ctaChanged=false;
  PageProfile? _baseline;
  Object? _loadError;
  final Map<String,String> _serverErrors={};
  bool _saving=false,_retired=false,_loading=true,_review=false;
  late final Services _services;
  late final String _target;
  String? _owner;
  late final int _epoch,_session;
  StreamSubscription<void>? _credentials;
  String? get _actor=>_services.api.hasSession && _services.session.isValidated &&
      _services.session.status==AuthStatus.signedIn?_services.session.profileCacheOwner:null;
  bool get _current=>mounted && !_retired && _owner!=null && _owner==_actor &&
      _epoch==_services.api.credentialEpoch && _session==_services.api.sessionGeneration &&
      _target==widget.page.id && (widget.scopeCurrent?.call()??true);

  @override
  void initState() {
    super.initState();
    _services=NexoraScope.of(context);_owner=_actor;_target=widget.page.id;
    _epoch=_services.api.credentialEpoch;_session=_services.api.sessionGeneration;
    _services.session.addListener(_checkScope);
    _credentials=_services.api.credentialEpochChanges.listen((_)=>_checkScope());
    widget.scopeRetired?.addListener(_retire);
    _readCurrent();
  }
  @override
  void didUpdateWidget(PageContactEditor oldWidget) {
    super.didUpdateWidget(oldWidget);
    if(oldWidget.page.id!=widget.page.id) _retire();
  }
  void _checkScope(){if(!_current) _retire();}
  void _clearDraft() {
    _phone.clear();_email.clear();_address.clear();_website.clear();_ctaUrl.clear();
    _ctaType='';_ctaChanged=false;_baseline=null;_serverErrors.clear();
  }
  void _retire() {
    if(!mounted || _retired) return;
    _retired=true;_clearDraft();
    setState((){});
  }
  void _populate(PageProfile page) {
    _baseline=page;_phone.text=page.contactPhone??'';_email.text=page.contactEmail??'';
    _address.text=page.contactAddress??'';_website.text=page.websiteUrl??'';
    _ctaUrl.text=page.ctaUrl??'';
    _ctaType=PageContactRules.ctaTypes.contains(page.ctaType)?page.ctaType!:'';
    _ctaChanged=false;_formKey=GlobalKey<FormState>();_serverErrors.clear();
  }
  Future<void> _readCurrent() async {
    if(!_current) { _retire();return; }
    final reviewing=_review;
    setState((){_loading=true;_loadError=null;});
    try {
      final page=await _services.pages.byIdExact(_target);
      if(!_current) return;
      if(!page.isAdmin) {_retire();return;}
      // A deliberate read after an ambiguous mutation is a new current view, not a save receipt.
      if(reviewing && mounted) {
        Navigator.of(context).pop(page);return;
      }
      setState((){_populate(page);_loading=false;});
    } catch(error) {
      if(!_current) return;
      if(error is ApiException && (error.isForbidden||error.isNotFound)) {_retire();return;}
      setState((){_loading=false;_loadError=error;});
    }
  }
  bool _sameContacts(PageProfile a,PageProfile b)=>a.id==b.id && a.ownerUserId==b.ownerUserId &&
      a.viewerRole==b.viewerRole && a.state==b.state && a.contactPhone==b.contactPhone &&
      a.contactEmail==b.contactEmail && a.contactAddress==b.contactAddress && a.websiteUrl==b.websiteUrl &&
      a.ctaType==b.ctaType && a.ctaUrl==b.ctaUrl;

  @override
  void dispose() {
    _services.session.removeListener(_checkScope);_credentials?.cancel();
    widget.scopeRetired?.removeListener(_retire);
    _phone.dispose();_email.dispose();_address.dispose();_website.dispose();_ctaUrl.dispose();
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
    if(!_current || _saving || _loading || _review || _baseline==null) return;
    final l10n = L10n.of(context);
    setState(() => _serverErrors.clear());
    if (!(_formKey.currentState?.validate() ?? false)) return;
    final page = _baseline!;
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
    if (_ctaChanged || (PageContactRules.ctaTypes.contains(originalType) && _ctaType.isNotEmpty && url != originalUrl)) {
      // The type and link travel together: the server applies them as one call to action.
      changes['ctaType'] = _ctaType;
      if (_ctaType.isNotEmpty && PageContactRules.needsUrl(_ctaType)) changes['ctaUrl'] = url;
    }
    if (changes.isEmpty) {
      Navigator.of(context).pop();
      return;
    }
    setState(() => _saving = true);
    var dispatched=false;
    try {
      final fresh=await _services.pages.byIdExact(_target);
      if(!_current) return;
      if(!fresh.isAdmin) {_retire();return;}
      if(!_sameContacts(fresh,page)) {setState((){_saving=false;_review=true;});return;}
      dispatched=true;
      final updated=await _services.pages.updateContacts(fresh,changes);
      if (!mounted || !_current) return;
      showMessage(context, l10n.pageEditSaved);
      Navigator.of(context).pop(updated);
    } catch (error) {
      if (!mounted || !_current) return;
      setState(() => _saving = false);
      if(error is ApiException && (error.isForbidden||error.isNotFound)) {_retire();return;}
      if (dispatched && error is ApiException && (error.status==400||error.status==422)) {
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
      if(dispatched) {setState(()=>_review=true);}
      else {showMessage(context,describeError(error),isError:true);}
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
    if(_loading || _baseline==null) {
      return Scaffold(appBar:AppBar(title:Text(l10n.pageEditTitle)),body:_loading?const LoadingState():
          ErrorStateView(error:_loadError??const FormatException('Page contact unavailable'),onRetry:_readCurrent));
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
              onPressed: _saving || _review ? null : _save,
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
            if(_review) ...[
              NoticeBanner(message:l10n.pageEditReviewUnconfirmed,icon:Icons.info_outline,tone:NoticeTone.warning,
                onAction:_readCurrent,actionLabel:l10n.pageEditReviewRefresh),
              const SizedBox(height:Space.x12),
              if(_loadError!=null) Text(l10n.pageEditReviewReadFailed),
            ],
            Semantics(
              header: true,
              child: Text(l10n.pageDetailContact,
                  style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600)),
            ),
            const SizedBox(height: Space.x8),
            TextFormField(
              key: const Key('page-edit-phone'),
              controller: _phone,
              enabled: !_saving && !_review,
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
              enabled: !_saving && !_review,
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
              enabled: !_saving && !_review,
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
              enabled: !_saving && !_review,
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
              onChanged: _saving || _review
                  ? null
                  : (value) => setState(() {
                        _ctaType = value ?? '';
                        _ctaChanged=true;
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
                enabled: !_saving && !_review,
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
