/**
 * The API contract, derived from the server rather than described by hand.
 *
 * `src/generated/openapi.d.ts` is emitted by `openapi-typescript` from `openapi.json`, which is
 * fetched from the running API's springdoc document. Nothing in this package is hand-written except
 * the aliases below, and those only rename — they never restate a shape.
 *
 * <h2>Why this package exists</h2>
 * `apps/web` previously declared the API's response types by hand. One of them was wrong:
 * `POST /auth/login` returns its tokens nested under `tokens`, and the hand-written type said they
 * were at the top level. It type-checked perfectly, and at runtime `accessToken` was `undefined`, so
 * the app wrote an empty session cookie, reported a successful sign-in, and bounced straight back to
 * the login page. Nothing logged an error, and every browser test failed somewhere unrelated.
 *
 * A hand-written type is a claim about another program. This one had been true when written and was
 * not true any more, and nothing anywhere could notice. Generation removes the possibility.
 *
 * <h2>Why aliases at all, rather than importing the generated tree everywhere</h2>
 * The generated form is `components['schemas']['LoginResponse']`, which is noisy at every use site and
 * couples call sites to the generator's output shape. These aliases are the stable surface. Renaming
 * is safe because a rename cannot silently disagree with the server: if `LoginResponse` disappears
 * from the document, the alias stops compiling.
 *
 * <h2>How to change it</h2>
 * Never edit `src/generated/`. Change the Java, then:
 *
 *   pnpm --filter @nexora/contracts sync     # refresh openapi.json from a running API
 *   pnpm --filter @nexora/contracts build    # regenerate and typecheck
 *
 * CI re-fetches the document and fails if the committed copy has drifted, so a backend change that
 * skips this step is a red build rather than a runtime surprise.
 */

import type { components, paths } from './generated/openapi';

/** Every schema the document defines, for the cases where a direct lookup is clearer. */
export type Schemas = components['schemas'];

/** The full path tree, for building a typed client later. Exported so it is not lost. */
export type Paths = paths;

// ---------------------------------------------------------------------------- authentication

/**
 * The flat token envelope: `POST /auth/verify-email` and `POST /auth/refresh` return this directly.
 *
 * `POST /auth/login` and `POST /auth/mfa` nest it under `tokens` instead — see {@link LoginResponse}.
 * That asymmetry is real, and it is the one this package was created to stop people guessing about.
 */
export type TokenResponse = Schemas['TokenResponse'];

/** The result of the password step. Tokens are present only when `status` is `AUTHENTICATED`. */
export type LoginResponse = Schemas['LoginResponse'];

export type MfaChallengeResponse = Schemas['MfaChallengeResponse'];
export type LoginRequest = Schemas['LoginRequest'];
export type RegisterRequest = Schemas['RegisterRequest'];

/** The uniform signup / resend acknowledgement. Identical whether or not the address was taken. */
export type VerificationPendingResponse = Schemas['VerificationPendingResponse'];

export type SessionResponse = Schemas['SessionResponse'];

// ---------------------------------------------------------------------------- identity

/**
 * What `GET /api/v1/users/me` returns.
 *
 * `ProfileView`, not a dedicated "me" shape — worth naming explicitly, because the web app had
 * invented a `MeResponse` interface that no server type corresponds to.
 */
export type ProfileView = Schemas['ProfileView'];

// ---------------------------------------------------------------------------- posts and feed

export type PostView = Schemas['PostView'];
export type EntitySpan = Schemas['EntitySpan'];
export type FeedResponse = Schemas['FeedResponse'];
export type CreatePostRequest = Schemas['CreatePostRequest'];
export type ReactionStateResponse = Schemas['ReactionStateResponse'];
export type CommentView = Schemas['CommentView'];
export type CreateCommentRequest = Schemas['CreateCommentRequest'];

// ---------------------------------------------------------------------------- notifications

export type NotificationView = Schemas['NotificationView'];

// ---------------------------------------------------------------------------- meta

export type ClientConfig = Schemas['ClientConfig'];
export type ReactionType = Schemas['ReactionType'];
