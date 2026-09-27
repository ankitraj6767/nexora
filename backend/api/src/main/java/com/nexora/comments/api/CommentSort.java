package com.nexora.comments.api;

/**
 * How a post's top-level comments are ordered. Replies are unaffected: they always stay grouped under their
 * root, oldest first, because a reply read before what it answers is incoherent whatever the roots' order.
 *
 * <p>{@link #OLDEST} is the default and is exactly the order the endpoint had before this parameter existed —
 * pinned first, then oldest first — so a client that sends no {@code sort} sees no change.
 */
public enum CommentSort {

    /** Pinned first, then a heuristic mixing engagement, recency and the post author's involvement. */
    RELEVANT,

    /** Pinned first, then newest first. */
    NEWEST,

    /** Pinned first, then oldest first. The default. */
    OLDEST,

    /** Pinned first, then by reaction count, ties broken newest first. */
    MOST_LIKED
}
