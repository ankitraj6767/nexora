/**
 * Every piece of branding, in one object.
 *
 * Brief §2 requires that replacing the branding be easy, which in practice means one rule:
 * the string "Nexora" must appear in exactly one place in the client codebase. Not in a page
 * title, not in an email template, not in a toast message. A rename that requires grepping is a
 * rename nobody does, and the residue shows up in the least-visited screens — the password-reset
 * email, the empty state on the blocked-accounts page.
 *
 * The backend has its own copy under `nexora.branding` in application.yml, because a server
 * cannot import a TypeScript module. Those two are the only places, and
 * `GET /api/v1/meta/config` is how a client can check it agrees with the server at runtime.
 */
export const brand = {
  /** Shown to users. */
  name: 'Nexora',

  /** Used where a shorter form reads better, e.g. a mobile tab bar. */
  shortName: 'Nexora',

  /**
   * Reverse-DNS identifier. Feeds bundle ids, deep-link schemes and analytics namespaces, so
   * changing it is a migration rather than a rename.
   */
  identifier: 'com.nexora',

  /** Used in page titles: "Home · Nexora". A middot rather than a hyphen or a pipe. */
  titleSeparator: '·',

  tagline: 'People, communities and conversations.',

  /**
   * Sender identity for transactional mail. There is no marketing mail, and no unsubscribe
   * link, because everything sent today is transactional — a verification code or a security
   * alert. Adding a marketing sender means adding consent tracking first.
   */
  email: {
    fromName: 'Nexora',
    fromAddress: 'no-reply@nexora.example',
    supportAddress: 'support@nexora.example',
  },

  /**
   * Where legal and policy copy lives. Deliberately not implemented as pages yet — these point
   * at paths that will 404 until the documents exist, and the client renders them as links only
   * when `legal.published` is true, so there is no dead link in the UI.
   */
  legal: {
    published: false,
    termsPath: '/legal/terms',
    privacyPath: '/legal/privacy',
    cookiesPath: '/legal/cookies',
  },
} as const;

export type Brand = typeof brand;
