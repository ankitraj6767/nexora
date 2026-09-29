import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/util/page_contact_rules.dart';
import 'package:nexora_mobile/src/models/page_profile.dart';

/// The client mirror of the server's `PageContactRules`. Each case is one the server decides the same way, so
/// the edit form never passes something the server will refuse (or refuses something it would accept).
void main() {
  group('CTA url', () {
    test('accepts an absolute https url with a dotted host', () {
      expect(PageContactRules.isValidCtaUrl('https://shop.example.com/sale?x=1'), isTrue);
      expect(PageContactRules.isValidCtaUrl('  https://example.com  '), isTrue);
    });

    test('refuses http, other schemes, and scheme-less text', () {
      expect(PageContactRules.isValidCtaUrl('http://example.com'), isFalse);
      expect(PageContactRules.isValidCtaUrl('javascript:alert(1)'), isFalse);
      expect(PageContactRules.isValidCtaUrl('data:text/html,hi'), isFalse);
      expect(PageContactRules.isValidCtaUrl('example.com'), isFalse);
      expect(PageContactRules.isValidCtaUrl('https:example.com'), isFalse);
      expect(PageContactRules.isValidCtaUrl(''), isFalse);
      expect(PageContactRules.isValidCtaUrl(null), isFalse);
    });

    test('refuses dotless hosts, credentials, whitespace and over-long urls', () {
      expect(PageContactRules.isValidCtaUrl('https://localhost/x'), isFalse);
      expect(PageContactRules.isValidCtaUrl('https://bank.example@evil.example/'), isFalse);
      expect(PageContactRules.isValidCtaUrl('https://exa mple.com'), isFalse);
      expect(PageContactRules.isValidCtaUrl('https://example.com/${'a' * 500}'), isFalse);
    });

    test('website allows http as well as https, nothing else', () {
      expect(PageContactRules.isValidWebsiteUrl('http://example.com'), isTrue);
      expect(PageContactRules.isValidWebsiteUrl('https://example.com'), isTrue);
      expect(PageContactRules.isValidWebsiteUrl('ftp://example.com'), isFalse);
    });

    test('only CALL and EMAIL go without a url', () {
      for (final type in PageContactRules.ctaTypes) {
        expect(PageContactRules.needsUrl(type), type != 'CALL' && type != 'EMAIL', reason: type);
      }
      expect(PageContactRules.ctaTypes, hasLength(9));
    });
  });

  group('phone', () {
    test('accepts 6–15 digits with an optional + and separators', () {
      expect(PageContactRules.isValidPhone('+91 98765 43210'), isTrue);
      expect(PageContactRules.isValidPhone('(020) 7946-0958'), isTrue);
      expect(PageContactRules.isValidPhone('123456'), isTrue);
    });

    test('refuses too few or too many digits, letters, and more than 20 characters', () {
      expect(PageContactRules.isValidPhone('12345'), isFalse);
      expect(PageContactRules.isValidPhone('1234567890123456'), isFalse);
      expect(PageContactRules.isValidPhone('+91 CALL NOW'), isFalse);
      expect(PageContactRules.isValidPhone('1 2 3 4 5 6 7 8 9 0 1'), isFalse);
      expect(PageContactRules.isValidPhone('9+1234567'), isFalse);
      expect(PageContactRules.isValidPhone(null), isFalse);
    });

    test('tel: target keeps only the + and the digits', () {
      expect(PageContactRules.telUri('+91 98765-43210').toString(), 'tel:+919876543210');
      expect(PageContactRules.telUri('(020) 7946 0958').toString(), 'tel:02079460958');
    });
  });

  group('email', () {
    test('is shape-checked loosely', () {
      expect(PageContactRules.isValidEmail('hello@shop.example'), isTrue);
      expect(PageContactRules.isValidEmail('hello@localhost'), isFalse);
      expect(PageContactRules.isValidEmail('hello world@shop.example'), isFalse);
      expect(PageContactRules.isValidEmail('@shop.example'), isFalse);
    });
  });

  group('PageProfile call to action', () {
    PageProfile page(Map<String, dynamic> extra) =>
        PageProfile.fromJson({'id': 'p1', 'state': 'PUBLISHED', ...extra});

    test('reads ctaType and contactAddress from the PageView', () {
      final profile = page({
        'ctaType': 'BOOK_NOW',
        'ctaUrl': 'https://book.example.com',
        'contactAddress': '1 Main Street',
      });
      expect(profile.ctaType, 'BOOK_NOW');
      expect(profile.contactAddress, '1 Main Street');
      expect(profile.ctaTarget.toString(), 'https://book.example.com');
    });

    test('CALL and EMAIL target the contact details, and vanish without them', () {
      expect(page({'ctaType': 'CALL', 'contactPhone': '+1 555 010 9999'}).ctaTarget.toString(),
          'tel:+15550109999');
      expect(page({'ctaType': 'EMAIL', 'contactEmail': 'a@b.example'}).ctaTarget.toString(),
          'mailto:a@b.example');
      expect(page({'ctaType': 'CALL'}).hasCta, isFalse);
      expect(page({'ctaType': 'LEARN_MORE', 'ctaUrl': 'http://plain.example'}).hasCta, isFalse);
      expect(page({}).hasCta, isFalse);
    });
  });
}
