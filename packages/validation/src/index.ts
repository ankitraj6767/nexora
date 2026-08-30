/**
 * Client-side input rules.
 *
 * ## The purpose, and the trap this package avoids
 *
 * A form should refuse locally exactly what the API would refuse remotely. When it refuses *less*, the
 * user submits and gets a server error for something the form could have told them instantly. When it
 * refuses *more*, the form rejects input the server would have accepted — which is worse, because there
 * is no error message anywhere explaining a rule that does not really exist.
 *
 * The obvious way to build this is a file of constants copied from the Java. That is the trap: it
 * creates a second source of truth for values that already have one, and it drifts silently. So this
 * package draws a deliberate line.
 *
 * **Structural rules are mirrored here.** The handle charset and shape are a canonical product decision
 * (`docs/architecture/CANONICAL_DECISIONS.md` §1), compiled into the server, and changing them is a
 * migration rather than a config edit. Mirroring them is safe, and `handle.contract.test` style
 * assertions in the backend keep the two regexes in step.
 *
 * **Numeric limits are NOT mirrored here.** `postBodyMaxChars`, `commentBodyMaxChars`,
 * `mediaPerPostMax`, password min/max — all of these come from `nexora.limits` and `nexora.password`
 * configuration, are deployment-tunable, and are already published to clients by
 * `GET /api/v1/meta/config`. So the validators below *take them as arguments*. A caller that has not
 * fetched the config cannot accidentally validate against a stale hardcoded number, because there is no
 * hardcoded number to reach for.
 *
 * That asymmetry is the whole design. Anything a deployment can change is passed in; anything only a
 * migration can change is here.
 */

// ---------------------------------------------------------------------------- result shape

/**
 * The outcome of validating one field.
 *
 * A `reason` code alongside the message so a caller can branch — for example to offer handle
 * suggestions only when the problem is availability rather than shape.
 */
export type FieldValidation =
  | { readonly valid: true }
  | { readonly valid: false; readonly reason: string; readonly message: string };

const ok: FieldValidation = { valid: true };

const bad = (reason: string, message: string): FieldValidation => ({
  valid: false,
  reason,
  message,
});

// ---------------------------------------------------------------------------- handles

/**
 * Handle rules, mirroring `com.nexora.identity.domain.HandleNormaliser`.
 *
 * ASCII-only, and that is deliberate rather than a limitation. Nexora accepts Unicode in post bodies,
 * display names, hashtags and community names; a handle is the exception because a handle is an
 * *identity claim* — what you type to find someone and read to confirm you are in the right
 * conversation. Unicode makes visually identical handles trivial (Cyrillic `а` for Latin `a`, Greek `ο`
 * for `o`) and nobody can tell them apart at 14px on a phone. Display names carry the expressive weight,
 * where a lookalike is a nuisance rather than a credential.
 */
export const HANDLE_MIN_LENGTH = 3;
export const HANDLE_MAX_LENGTH = 24;

/**
 * Must start and end alphanumeric, with `_` and `.` allowed only in the middle.
 *
 * Anchored, fixed-length, single character classes, no nesting and no backreference — so it is linear
 * and cannot be made to backtrack. Worth stating because the server deliberately routes user input
 * through `LinearScanner` rather than regex; this one is safe by construction, which is why it is
 * allowed to be a regex at all.
 */
const HANDLE_SHAPE = /^[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]$/;

/**
 * Doubled or adjacent separators, which are how `nexora..help` masquerades as `nexora.help`.
 *
 * Checked separately from {@link HANDLE_SHAPE} rather than folded into it, because expressing "no two
 * adjacent separators" in the same pattern needs a lookahead — and the point of the note above is that
 * this pattern stays trivially linear.
 */
const ADJACENT_SEPARATORS = ['..', '__', '._', '_.'];

/**
 * Validates a handle against the server's rule.
 *
 * Does **not** check availability. That needs the server, returns `409 HANDLE_TAKEN` or
 * `409 HANDLE_RESERVED`, and also covers the confusable-skeleton collision — `nexora_he1p` is a
 * perfectly valid *shape* that the server will still refuse because it folds onto `nexora_help`. A
 * client cannot compute that answer and should not pretend to.
 */
export function validateHandle(raw: string): FieldValidation {
  if (raw.length === 0) {
    return bad('REQUIRED', 'Choose a username.');
  }

  // Lower-cased before every check, matching the server, so a user typing "Ankit" is told about length
  // or characters rather than about case — case is not something we refuse, it is something we fold.
  const handle = raw.toLowerCase();

  if (handle.length < HANDLE_MIN_LENGTH) {
    return bad('TOO_SHORT', `Usernames are at least ${HANDLE_MIN_LENGTH} characters.`);
  }
  if (handle.length > HANDLE_MAX_LENGTH) {
    return bad('TOO_LONG', `Usernames are at most ${HANDLE_MAX_LENGTH} characters.`);
  }
  if (!HANDLE_SHAPE.test(handle)) {
    // One message for several distinct shape failures on purpose. Enumerating them ("must not start
    // with a dot", "must not end with an underscore", …) produces a wall of rules for a field where
    // showing the permitted alphabet once is more useful.
    return bad(
      'SHAPE',
      'Usernames can use letters, numbers, dots and underscores, and must start and end with a letter or number.',
    );
  }
  for (const pair of ADJACENT_SEPARATORS) {
    if (handle.includes(pair)) {
      return bad('ADJACENT_SEPARATORS', 'Dots and underscores cannot sit next to each other.');
    }
  }
  return ok;
}

/** Lower-cases and trims, matching `HandleNormaliser.normalise`. Does not validate. */
export function normaliseHandle(raw: string): string {
  return raw.trim().toLowerCase();
}

// ---------------------------------------------------------------------------- passwords

/**
 * Limits the server publishes via `GET /api/v1/meta/config`.
 *
 * Passed in rather than hardcoded because `nexora.password.min-length` is deployment configuration. A
 * client that hardcoded 12 and met a deployment configured to 14 would let somebody submit a password
 * the server then rejects, on a form where the failure reads as "we lost your input".
 */
export type PasswordLimits = {
  readonly minLength: number;
  readonly maxLength: number;
};

/**
 * What the client can check about a password, and nothing more.
 *
 * ## What is deliberately not checked here
 *
 * The server's `PasswordPolicy` also rejects a local deny-list of roughly 150 published breach-list
 * entries, compared after undoing leetspeak substitutions, and rejects a password containing the
 * account's own handle or email. None of that is replicated:
 *
 * - the deny-list is ~150 entries plus a folding algorithm, and shipping it to the browser both bloats
 *   the bundle and publishes the list;
 * - the handle/email containment check needs the values the user is registering with, which the server
 *   already has;
 * - most importantly, a client-side check that *passes* proves nothing. The server checks again
 *   regardless, so duplicating it here buys a marginally earlier error at the cost of a second
 *   implementation to keep correct.
 *
 * So this checks length and obvious emptiness — the two things a user can fix before submitting — and
 * lets the server own the rest. `PASSWORD_BREACHED` and `PASSWORD_REUSED` are real API error codes and
 * a form must render them.
 *
 * There is also **no composition rule** (no "one uppercase, one digit, one symbol"). That is a
 * deliberate product decision, not an omission: composition rules measurably push people towards
 * `Password1!` and away from long passphrases, which is the opposite of the goal.
 */
export function validatePassword(password: string, limits: PasswordLimits): FieldValidation {
  if (password.length === 0) {
    return bad('REQUIRED', 'Choose a password.');
  }
  if (password.length < limits.minLength) {
    return bad(
      'TOO_SHORT',
      `Use at least ${limits.minLength} characters. A short phrase works well.`,
    );
  }
  if (password.length > limits.maxLength) {
    return bad('TOO_LONG', `Passwords can be up to ${limits.maxLength} characters.`);
  }
  return ok;
}

// ---------------------------------------------------------------------------- email

/**
 * A permissive email check.
 *
 * Deliberately permissive, and this is the one validator where being strict is the mistake. A form that
 * refuses a valid address is unrecoverable for that user — there is no way for them to argue with it —
 * and the set of genuinely valid addresses is far wider than any pattern people write by hand
 * (`user+tag@`, quoted locals, new TLDs, non-ASCII domains). The only authority on whether an address
 * works is whether a message sent to it arrives, which is exactly what the verification step does.
 *
 * So this catches the typo class only: no `@`, nothing before it, nothing after it, no dot in the
 * domain, stray whitespace.
 */
export function validateEmail(raw: string): FieldValidation {
  const email = raw.trim();

  if (email.length === 0) {
    return bad('REQUIRED', 'Enter your email address.');
  }
  if (email.length > 254) {
    // RFC 5321's practical ceiling on a forward path.
    return bad('TOO_LONG', 'That email address is too long.');
  }
  if (/\s/.test(email)) {
    return bad('WHITESPACE', 'Email addresses cannot contain spaces.');
  }

  const at = email.lastIndexOf('@');
  if (at <= 0 || at === email.length - 1) {
    return bad('SHAPE', 'Enter a complete email address, like you@example.com.');
  }
  const domain = email.slice(at + 1);
  if (!domain.includes('.') || domain.startsWith('.') || domain.endsWith('.')) {
    return bad('SHAPE', 'Enter a complete email address, like you@example.com.');
  }
  return ok;
}

// ---------------------------------------------------------------------------- content bodies

/**
 * Validates a post or comment body against a limit fetched from `/meta/config`.
 *
 * ## Counting code points, not UTF-16 units
 *
 * `string.length` counts UTF-16 code units, so an emoji outside the BMP counts as 2 and a flag counts
 * as 4. The server counts code points. A composer using `.length` therefore shows a character count
 * that disagrees with the server's, and refuses a post the server would accept — which looks like a bug
 * in the counter because it *is* one.
 *
 * `[...text].length` iterates code points. It still does not count *grapheme clusters* (a family emoji
 * is several code points), and that is correct: it matches the server, which is the property that
 * matters. A counter that matches neither the server nor human intuition would be worse than one that
 * matches the server.
 */
export function countCharacters(text: string): number {
  return [...text].length;
}

export function validateBody(text: string, maxChars: number): FieldValidation {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return bad('EMPTY', 'Write something first.');
  }
  const count = countCharacters(trimmed);
  if (count > maxChars) {
    return bad('TOO_LONG', `That is ${count - maxChars} characters over the limit.`);
  }
  return ok;
}

/**
 * How many characters remain, for a composer's counter.
 *
 * Can go negative on purpose. A counter that clamps at zero hides how much the user has to cut, and the
 * composer deliberately does not truncate a paste — silently losing text is worse than showing `-140`.
 */
export function charactersRemaining(text: string, maxChars: number): number {
  return maxChars - countCharacters(text);
}

// ---------------------------------------------------------------------------- moderation input

/**
 * The minimum length the server enforces on a moderator's rationale and on a policy rule citation.
 *
 * Mirrored here, unlike other numbers, because it is not configuration — it is a control. A decision
 * citing "violates our guidelines" has removed the subject's ability to contest it while appearing to
 * preserve it, so the server refuses a citation shorter than 8 characters and a rationale shorter than
 * 20. Reproducing the check client-side means the reviewer finds out before losing their claim on the
 * case, which is the whole reason the admin console validates locally at all.
 */
export const POLICY_RULE_MIN_LENGTH = 8;
export const RATIONALE_MIN_LENGTH = 20;

export function validatePolicyRule(raw: string): FieldValidation {
  if (raw.trim().length < POLICY_RULE_MIN_LENGTH) {
    return bad(
      'TOO_SHORT',
      'Cite the specific rule broken, not a category. This is what the account is told and what their appeal is answered against.',
    );
  }
  return ok;
}

export function validateRationale(raw: string): FieldValidation {
  if (raw.trim().length < RATIONALE_MIN_LENGTH) {
    return bad('TOO_SHORT', 'Explain the decision in a sentence. This is read on appeal.');
  }
  return ok;
}
