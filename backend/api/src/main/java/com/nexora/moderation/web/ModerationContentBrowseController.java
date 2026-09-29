package com.nexora.moderation.web;

import com.nexora.moderation.domain.ContentBrowseService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.platform.web.RequestContext;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.UUID;

/**
 * The staff content browser: {@code GET /api/v1/moderation/content/{type}} lists posts, comments, short videos,
 * stories, pages or communities newest first, as metadata rows, next to {@link ModerationConsoleController}'s
 * one-target lookup at {@code /content/{type}/{id}}.
 *
 * <p>The lookup's permission and justification header, because a browser that reaches every audience and state is
 * the same kind of access; a page and a community add their staff read inside the service. Audited by the service
 * as a list read ({@code moderation.content.listed}) in the request's transaction. See {@link ContentBrowseService}.
 */
@RestController
@RequestMapping("/api/v1/moderation")
public class ModerationContentBrowseController {

    private final ContentBrowseService browser;

    public ModerationContentBrowseController(ContentBrowseService browser) {
        this.browser = browser;
    }

    /**
     * One page of metadata rows. No bodies: open a row through {@code GET /content/{type}/{id}}.
     *
     * @param state       one of the type's states (see {@code MODERATION_SYSTEM.md}); any case
     * @param hasOpenCase only rows with ({@code true}) or without ({@code false}) an open case the caller may see
     * @param labelled    only rows with ({@code true}) or without ({@code false}) an active safety label
     * @param authorId    the author, or a page's or community's owner
     * @param since       created at or after
     * @param until       created before
     */
    @GetMapping("/content/{targetType}")
    @RequiresPermission(value = Permission.POSTS_POST_READ_CASE, requiresJustification = true, audited = true)
    public ContentBrowseService.ContentPage browse(
            @PathVariable String targetType,
            @RequestParam(name = "state", required = false) String state,
            @RequestParam(name = "hasOpenCase", required = false) Boolean hasOpenCase,
            @RequestParam(name = "labelled", required = false) Boolean labelled,
            @RequestParam(name = "authorId", required = false) UUID authorId,
            @RequestParam(name = "since", required = false) Instant since,
            @RequestParam(name = "until", required = false) Instant until,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", required = false) Integer limit,
            @RequestHeader(RequestContext.HEADER_JUSTIFICATION) String justification) {
        return browser.list(CurrentPrincipal.require(), targetType,
                new ContentBrowseService.Filter(state, hasOpenCase, labelled, authorId, since, until),
                cursor, limit, justification);
    }
}
