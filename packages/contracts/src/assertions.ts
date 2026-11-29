/**
 * Compile-time assertions about the contract.
 *
 * There is no test runner here and none is needed: `tsc --noEmit` *is* the assertion. A
 * `@ts-expect-error` fails the build if the error it expects stops happening, which is what makes
 * these regression tests rather than comments — if someone reintroduces a flat login type, or the
 * server changes shape, one of these stops compiling.
 *
 * Every assertion below corresponds to a defect that actually shipped. They are kept because the
 * reasoning that produced the bug was reasonable at the time, which means it can recur.
 */

import type { LoginResponse, TokenResponse, ProfileView, Paths } from './index';

/* -------------------------------------------------------------------------- login token nesting */

/**
 * `POST /auth/login` does NOT return tokens at the top level.
 *
 * This is the defect. `apps/web` declared the login response as a flat token envelope, so
 * `response.accessToken` compiled cleanly and evaluated to `undefined` at runtime. The app wrote an
 * empty session cookie, reported a successful sign-in, redirected to the feed, and the feed bounced
 * straight back to the login page. Nothing logged an error, and the whole browser suite failed in
 * unrelated places.
 */
// @ts-expect-error LoginResponse has no top-level accessToken — the tokens are nested under `tokens`.
export type LoginResponseHasNoTopLevelAccessToken = LoginResponse['accessToken'];

// @ts-expect-error Nor refreshToken, for the same reason.
export type LoginResponseHasNoTopLevelRefreshToken = LoginResponse['refreshToken'];

/** The tokens are here. No error expected: this line failing means the server shape moved. */
export type LoginResponseNestsItsTokens = NonNullable<LoginResponse['tokens']>;

/** And what is nested is the same envelope the flat endpoints return directly. */
declare const _nestedTokenResponse: LoginResponseNestsItsTokens;
const _nestedIsATokenResponse: TokenResponse = _nestedTokenResponse;
void _nestedIsATokenResponse;

/* ------------------------------------------------------------- optionality forces real narrowing */

/**
 * A generated token envelope is not directly usable as a session.
 *
 * springdoc cannot infer non-nullability from a Java record, so every field is optional. That is the
 * property worth keeping: it makes "I have a token" a claim the code has to prove, via
 * `toSessionTokens` in the web app, rather than an assumption that fails silently.
 */
// @ts-expect-error accessToken is optional in the contract, so it is not assignable to a required string.
const _cannotSkipNarrowing: { accessToken: string; refreshToken: string } = {} as TokenResponse;
void _cannotSkipNarrowing;

/* ---------------------------------------------------------------------------- users/me shape */

/**
 * `GET /api/v1/users/me` returns `ProfileView`.
 *
 * The web app had invented a `MeResponse` with `email`, `emailVerified`, `roles` and `createdAt` —
 * none of which the server sends. It went unnoticed because the only field ever read was `handle`.
 */
// @ts-expect-error ProfileView carries no `roles`; that field was invented by a hand-written type.
export type ProfileViewHasNoRoles = ProfileView['roles'];

/** What the layout actually reads. No error expected. */
export type ProfileViewHasAHandle = ProfileView['handle'];

/* ------------------------------------------------------------------------- portable media upload */

/** Request the portable ticket, then upload using the URL and method in its response. */
export type PortableMediaUploadTicket = Paths['/api/v1/media/tickets']['post'];

type AssertTrue<T extends true> = T;
// The local provider's opaque ticket destination is not a portable API route.
export type LocalUploadTransportIsNotPortable = AssertTrue<
  '/api/v1/media/local-upload' extends keyof Paths ? false : true
>;
