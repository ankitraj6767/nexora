/// Every piece of branding, in one place.
///
/// The same rule the web token package enforces (brief §2): the string "Nexora" appears in exactly
/// one place in the client, so a rename is one edit rather than a grep through the least-visited
/// screens. Page titles, the app bar, empty states and the sign-in header all read from here.
class Brand {
  const Brand._();

  static const String name = 'Nexora';
  static const String shortName = 'Nexora';
  static const String tagline = 'People, communities and conversations.';

  /// Reverse-DNS identifier. Matches the web token package and the Flutter application id.
  static const String identifier = 'com.nexora';

  /// A middot, matching the web title separator: "Home · Nexora".
  static const String titleSeparator = '·';
}
