package com.nexora.pages.domain;

import com.nexora.pages.api.PageRole;
import com.nexora.pages.infrastructure.PageRepository;
import com.nexora.pages.infrastructure.PageRoleRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/**
 * The one place a page read or write is authorized.
 *
 * <h2>Every gated path starts here, and it returns what it loaded</h2>
 * {@link Resolved} carries the page and the caller's role, so a caller never re-reads either — and, more
 * importantly, cannot reach a different answer than the gate did. That is the same shape
 * {@code CommunityAuthority} uses and it exists for the same reason: a projection that loads the membership
 * again is a projection that can disagree with the check.
 *
 * <h2>A draft page is a 404, not a 403</h2>
 * Whether a page exists is private until it is published. A {@code 403} on a draft would confirm that somebody
 * has registered that slug, which is exactly what a competitor watching for a product launch would use it for.
 * So the refusal for "no role on an unpublished page" is {@code PAGE_NOT_FOUND}, indistinguishable from a slug
 * nobody has claimed.
 *
 * <p>Once a page is published, refusals switch to {@code 403}: the page is plainly visible, so hiding it would
 * be incoherent and would make a client retry.
 */
@Component
public class PageAuthority {

    private final PageRepository pages;
    private final PageRoleRepository roles;

    public PageAuthority(PageRepository pages, PageRoleRepository roles) {
        this.pages = pages;
        this.roles = roles;
    }

    /**
     * Resolves a page for a reader.
     *
     * @throws NexoraException {@code PAGE_NOT_FOUND} when it does not exist, is deleted, or is unpublished and
     *         the caller holds no role on it
     */
    @Transactional(readOnly = true)
    public Resolved resolve(NexoraPrincipal viewer, UUID pageId) {
        PageEntity page = pages.findAnyById(pageId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.PAGE_NOT_FOUND));
        return attach(viewer, page);
    }

    /** By slug, which is the form that appears in a shared link. Same gate. */
    @Transactional(readOnly = true)
    public Resolved resolveBySlug(NexoraPrincipal viewer, String slug) {
        PageEntity page = pages.findBySlug(PageEntity.normaliseSlug(slug))
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.PAGE_NOT_FOUND));
        return attach(viewer, page);
    }

    /**
     * Applies the read gate to an already-loaded page.
     *
     * <p>Separate from {@link #resolve} so a list surface can reuse it without a second read per row.
     */
    @Transactional(readOnly = true)
    public Resolved attach(NexoraPrincipal viewer, PageEntity page) {
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        PageRole role = viewerId == null
                ? null
                : roles.find(page.getId(), viewerId).map(PageRoleEntity::getRole).orElse(null);

        if (page.isDeleted()) {
            throw NexoraException.notFound(ErrorCode.PAGE_NOT_FOUND);
        }
        if (!page.getState().isPublic() && role == null) {
            throw NexoraException.notFound(ErrorCode.PAGE_NOT_FOUND);
        }
        return new Resolved(page, role);
    }

    /**
     * Requires a role at least as strong as {@code minimum}.
     *
     * <p>{@code 403} rather than {@code 404} once the page is visible: the caller can see the page, so pretending
     * it is absent would make them reload rather than understand. A caller who cannot see the page at all has
     * already been refused with a {@code 404} by {@link #attach}.
     */
    @Transactional(readOnly = true)
    public Resolved require(NexoraPrincipal actor, UUID pageId, PageRole minimum) {
        Resolved resolved = resolve(actor, pageId);
        PageRole role = resolved.role();
        if (role == null || (role != minimum && !role.outranks(minimum))) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
        return resolved;
    }

    /** Requires {@code ADMIN}. The gate for roles, deletion, verification and settings. */
    @Transactional(readOnly = true)
    public Resolved requireAdmin(NexoraPrincipal actor, UUID pageId) {
        return require(actor, pageId, PageRole.ADMIN);
    }

    /**
     * Current administrator for a page mutation. Lock before loading the managed page so a concurrent
     * role, state or counter change cannot be overwritten by a stale entity. Preserve ordinary read refusals.
     */
    @Transactional
    public Resolved requireLockedAdmin(NexoraPrincipal actor, UUID pageId) {
        if (pages.lockAdminPage(pageId, actor.userId()).isEmpty()) {
            requireAdmin(actor, pageId);
            // A role granted between the two statements is not sufficient to write without the lock.
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }
        return requireAdmin(actor, pageId);
    }

    /** Requires {@code EDITOR} or better. The gate for publishing as the page. */
    @Transactional(readOnly = true)
    public Resolved requirePublisher(NexoraPrincipal actor, UUID pageId) {
        Resolved resolved = require(actor, pageId, PageRole.EDITOR);
        if (!resolved.page().getState().acceptsContent()) {
            // An editor on an unpublished page. Refused with a field-shaped reason rather than a bare 403,
            // because the fix is in the page's own settings and the caller can perform it.
            throw NexoraException.validation("state", "NOT_PUBLISHED",
                    "Publish the page before posting from it.");
        }
        return resolved;
    }

    /**
     * A page and the caller's standing on it.
     *
     * @param role the caller's role, or null when they hold none
     */
    public record Resolved(PageEntity page, PageRole role) {

        public boolean hasRole() {
            return role != null;
        }

        public boolean canAdminister() {
            return role != null && role.canAdminister();
        }

        /** Whether the caller may post as the page. Role <b>and</b> state — an editor on a draft cannot. */
        public boolean canPublish() {
            return role != null && role.canPublish() && page.getState().acceptsContent();
        }

        public Optional<PageRole> roleOptional() {
            return Optional.ofNullable(role);
        }
    }
}
