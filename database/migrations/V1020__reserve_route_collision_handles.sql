-- ---------------------------------------------------------------------------
-- V1020 — reserve two handles that collide with routes under /api/v1/users
--
-- `GET /api/v1/users/{handle}` shares its path space with every literal segment
-- mounted under the same prefix. Spring's PathPattern matcher prefers a literal
-- over a template, so the literal always wins — which means an account holding
-- that handle becomes permanently unreachable through the profile route.
--
-- 'me' is a pre-existing instance of this, not a new one. `GET /api/v1/users/me`
-- has existed since the profiles module landed and 'me' was never reserved, so
-- somebody could have registered it and quietly lost their own profile page.
--
-- 'summaries' is added by the batch profile-hydration endpoint
-- (`GET /api/v1/users/summaries`), which exists because every list surface in the
-- product — friends, blocks, friend requests, notification actors — receives bare
-- user ids and had no way to resolve them to a name.
--
-- Reserved in this table rather than as a code constant for the reason the table
-- was created: availability checks report a reserved handle as merely unavailable,
-- so the list stays non-enumerable, and reserving a name during an incident does
-- not need a deploy.
--
-- ON CONFLICT DO NOTHING because this migration must be safe against a database
-- where an operator has already reserved either name by hand.
--
-- NOTE: this closes the door for *new* registrations only. `AccountDirectory
-- .checkHandle` consults this table at signup, so an account that already holds
-- one of these handles keeps it and stays shadowed. Verifying that is an
-- operational step, recorded in TODO.md rather than done here — a migration that
-- renamed somebody's handle without telling them would be worse than the bug.
-- ---------------------------------------------------------------------------

INSERT INTO identity_reserved_handle (handle, reason) VALUES
    ('me',        'Route collision'),
    ('summaries', 'Route collision')
ON CONFLICT (handle) DO NOTHING;
