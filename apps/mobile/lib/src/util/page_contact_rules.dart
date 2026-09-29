/// Client-side mirror of the server's `PageContactRules` and call-to-action rules (brief §23).
///
/// The server is the authority and re-checks everything; these exist so the edit form can say what is wrong
/// before a round trip, in the same terms the server would. Every value here is rendered to visitors as a
/// button or link, which is why the CTA link is `https` only while the website may be `http` too, and why a
/// dotless host (`localhost`, an intranet name) or embedded credentials (`https://bank.example@evil.example`)
/// are refused.
///
/// Pure functions, so they are unit-tested without a widget tree (test/page_contact_rules_test.dart).
class PageContactRules {
  const PageContactRules._();

  /// Matches `pages_page.cta_url` and `website_url`.
  static const int urlMax = 500;

  /// Matches `pages_page.contact_email`.
  static const int emailMax = 320;

  /// Matches `pages_page.contact_phone`.
  static const int phoneMax = 20;

  /// Matches `pages_page.contact_address`.
  static const int addressMax = 300;

  /// The fixed set of `PageEntity.CallToAction` values, in the order the picker offers them.
  static const List<String> ctaTypes = [
    'LEARN_MORE',
    'SHOP_NOW',
    'SIGN_UP',
    'CONTACT_US',
    'BOOK_NOW',
    'DOWNLOAD',
    'WATCH_VIDEO',
    'CALL',
    'EMAIL',
  ];

  /// Whether [ctaType] carries an `https` link. `CALL` and `EMAIL` use the page's phone and email instead.
  static bool needsUrl(String ctaType) => ctaType != 'CALL' && ctaType != 'EMAIL';

  static final RegExp _email = RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$');
  static final RegExp _phoneChars = RegExp(r'^\+?[0-9 ().-]+$');
  static final RegExp _whitespace = RegExp(r'\s');

  /// A CTA link: an absolute `https` URL with a dotted host, no credentials, at most [urlMax] characters.
  static bool isValidCtaUrl(String? raw) => _absolute(raw, httpsOnly: true);

  /// A website: the same, but `http` is allowed — it is shown as a link, not a call to act.
  static bool isValidWebsiteUrl(String? raw) => _absolute(raw, httpsOnly: false);

  /// Deliberately loose: one `@`, something either side, a dot in the domain, no whitespace.
  static bool isValidEmail(String? raw) =>
      raw != null && raw.length <= emailMax && _email.hasMatch(raw);

  /// An optional leading `+`, then digits with spaces, dashes, dots or brackets; 6–15 digits in total.
  static bool isValidPhone(String? raw) {
    if (raw == null || raw.length > phoneMax || !_phoneChars.hasMatch(raw)) return false;
    final digits = raw.runes.where((rune) => rune >= 0x30 && rune <= 0x39).length;
    return digits >= 6 && digits <= 15;
  }

  /// The `tel:` target for a validated phone number: the leading `+` and the digits, nothing else.
  static Uri telUri(String phone) {
    final trimmed = phone.trim();
    final digits = trimmed.replaceAll(RegExp(r'[^0-9]'), '');
    return Uri(scheme: 'tel', path: trimmed.startsWith('+') ? '+$digits' : digits);
  }

  /// The `mailto:` target for a validated email address.
  static Uri mailtoUri(String email) => Uri(scheme: 'mailto', path: email.trim());

  static bool _absolute(String? raw, {required bool httpsOnly}) {
    if (raw == null) return false;
    final trimmed = raw.trim();
    if (trimmed.isEmpty || trimmed.length > urlMax || _whitespace.hasMatch(trimmed)) return false;
    final uri = Uri.tryParse(trimmed);
    if (uri == null) return false;
    final scheme = uri.scheme.toLowerCase();
    final allowed = httpsOnly ? scheme == 'https' : scheme == 'https' || scheme == 'http';
    if (!allowed) return false;
    // `https:example.com` parses with no authority; the server's URI calls that opaque and refuses it.
    if (!uri.hasAuthority) return false;
    final host = uri.host;
    // A dotless host (including localhost) resolves on the visitor's own device or network.
    if (host.isEmpty || !host.contains('.')) return false;
    // https://yourbank.example@evil.example/ — the classic credential-prefix disguise.
    if (uri.userInfo.isNotEmpty) return false;
    return true;
  }
}
