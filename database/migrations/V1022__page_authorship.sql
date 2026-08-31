-- ---------------------------------------------------------------------------
-- Page authorship
--
-- Turns `posts_post.author_page_id` from a column nothing writes into publishing
-- as a page. The column and its index have existed since V1005 (lines 146-149 and
-- 242-243); what was missing was the rules that make a page-authored post a
-- coherent object rather than an ordinary post with an extra id on it.
--
-- The human author does not go away
-- --------------------------------
-- `author_id` stays NOT NULL and keeps holding the account that pressed publish.
-- That is deliberate and it is the load-bearing decision here. Accountability is
-- per person: a moderation case, a rate limit, a posting restriction and an audit
-- trail all act on an account, and a page is not an account -- it cannot be
-- suspended, cannot hold a session and cannot be answerable. A schema that let
-- `author_id` go null in favour of a page would have no one to hold responsible
-- for what the page said.
--
-- Who is *shown* as the author is a separate question, answered in the read path:
-- `PostView` withholds the operator entirely on a page post, because which
-- employee posted for a brand is not public information. The column being present
-- is what lets moderation answer that question; the projection being silent is
-- what stops everybody else asking it.
--
-- Why the two constraints below rather than trusting the service
-- -------------------------------------------------------------
-- Both mirror a rule `PostService.create` already enforces, and both are here as
-- well because the failure mode is silent. A page post that slipped through with
-- a FRIENDS audience would be gated at read time against the *operator's*
-- friendships -- a brand's announcement visible to one employee's friends and
-- nobody else. Nothing would error; the post would simply not be where anybody
-- expected it. A constraint turns that into a write that fails loudly.
--
-- `author_page_id` still has no foreign key. MODULE_BOUNDARIES.md rule 4: a
-- cross-module reference is a raw uuid, because `pages_*` is another module's
-- schema slice. `scripts/verify-schema.sh` checks exactly this and would fail on
-- an FK here.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- A page post is public
--
-- The six-value audience set is closed (CANONICAL_DECISIONS.md section 6) and no
-- page-shaped value is added to it, for the same reason V1021 added no COMMUNITY
-- value: the audience is not the right place to express identity.
--
-- Instead a page post is pinned to PUBLIC. A page has followers, not friends, and
-- every narrower audience in the set is defined by the *author's* relationship
-- graph -- FRIENDS, FOLLOWERS and CUSTOM all resolve against `author_id`, which on
-- a page post is an employee. There is no narrower audience a page could express
-- that would mean what a reader would take it to mean.
--
-- The author's standing POST_VISIBILITY_CEILING is likewise not applied to a page
-- post, and that is the matching half of this rule rather than a hole in it: a
-- ceiling is a rule a person set about their own timeline presence, and it must not
-- silently narrow what a brand publishes. Both halves are stated in
-- PostService.create.
-- ---------------------------------------------------------------------------
ALTER TABLE posts_post ADD CONSTRAINT posts_post_page_is_public CHECK (
    author_page_id IS NULL OR audience = 'PUBLIC'
);

-- ---------------------------------------------------------------------------
-- A page post is not a community post
--
-- Refused rather than supported, because community membership is held by an
-- account and a page cannot hold one. A page post inside a community would be
-- attributed to a member the community never admitted, and the container gate --
-- which is keyed on `author_id` -- would admit it on the strength of the
-- operator's membership. The reader would see a brand posting in a community it
-- had never joined.
--
-- Stated as a constraint rather than left to the service because the two features
-- are independently reachable: `community_id` and `author_page_id` are both
-- nullable, both `updatable = false`, and a future caller composing them would
-- get a plausible-looking post with no correct reading.
-- ---------------------------------------------------------------------------
ALTER TABLE posts_post ADD CONSTRAINT posts_post_page_not_in_community CHECK (
    author_page_id IS NULL OR community_id IS NULL
);

-- ---------------------------------------------------------------------------
-- Page posts reach page followers
--
-- `feed_timeline_entry.source` records why a post is in a timeline, and the set is
-- constrained. PAGE is a sixth value rather than a reuse of FOLLOW, and the
-- distinction is not bookkeeping:
--
--   * `FeedRelationshipPurgeHandler` removes rows by source when a relationship
--     ends. Unfollowing a page must remove that page's posts and must not touch
--     posts by accounts the viewer still follows. With one shared value neither
--     purge could tell the two apart, so unfollowing a page would either leave its
--     posts in the timeline for ever or take unrelated posts with them.
--   * The followed-share floor is measured from this column. Page posts counted as
--     FOLLOW would inflate the measurement of a floor that exists to be measured
--     honestly.
--
-- Drop and re-add, because PostgreSQL has no "alter check constraint". Safe against
-- live data: the new set is a strict superset of the old one.
-- ---------------------------------------------------------------------------
ALTER TABLE feed_timeline_entry DROP CONSTRAINT feed_timeline_entry_source_valid;

ALTER TABLE feed_timeline_entry ADD CONSTRAINT feed_timeline_entry_source_valid CHECK (source IN (
    'FOLLOW', 'FRIEND', 'COMMUNITY', 'REPOST', 'RECOMMENDED', 'PAGE'
));

COMMENT ON COLUMN posts_post.author_page_id IS
    'The page this post was published as, or NULL for a post by an account. Raw uuid with no FK: '
    'pages_* is another module''s schema slice (MODULE_BOUNDARIES.md rule 4). author_id remains the '
    'account that pressed publish and is what moderation, rate limiting and audit act on; the read '
    'path withholds it from PostView so that which operator posted for a page is not public. A page '
    'post is always PUBLIC and never in a community -- see the two constraints added in V1022.';
