package com.nexora.posts.infrastructure;

/**
 * One row of engagement totals for a page, as the database computes them.
 *
 * <p>A JPQL constructor-expression target and nothing else. It lives in {@code infrastructure} rather than in
 * {@code api} because it is shaped by the query rather than by any caller: the boxed {@code Long}s are what
 * {@code SUM} and {@code COUNT} return, and the module's own port converts them into the record a caller sees.
 * Exposing this shape across the boundary would export a JPA detail as a contract.
 *
 * <p>Every field is non-null in practice — the query wraps each {@code SUM} in {@code COALESCE} because summing
 * over no rows yields null, and a page that has published nothing must report zeros rather than fail. Boxed
 * anyway, because a constructor expression that declared primitives would throw on the null this guards against
 * rather than being refused at compile time.
 */
public record PageEngagementRow(
        Long reactions,
        Long comments,
        Long shares,
        Long impressions,
        Long posts
) {

    private static long orZero(Long value) {
        return value == null ? 0L : value;
    }

    public long reactionsOrZero() {
        return orZero(reactions);
    }

    public long commentsOrZero() {
        return orZero(comments);
    }

    public long sharesOrZero() {
        return orZero(shares);
    }

    public long impressionsOrZero() {
        return orZero(impressions);
    }

    public long postsOrZero() {
        return orZero(posts);
    }
}
