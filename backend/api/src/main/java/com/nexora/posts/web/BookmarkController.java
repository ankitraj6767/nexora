package com.nexora.posts.web;

import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.posts.api.PostView;
import com.nexora.posts.domain.BookmarkEntity;
import com.nexora.posts.domain.BookmarkService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

/**
 * Saved posts.
 *
 * <h2>Nothing here is anonymous, and nothing here is visible to anybody else</h2>
 * A bookmark is a private note to yourself. No endpoint on any other surface reports that a post has been
 * saved, or by how many people — that is the difference between saving and reacting, and it is why the two are
 * separate actions rather than one with a flag.
 *
 * <p>Every route is scoped to the caller by the service, not by a path parameter. There is deliberately no
 * {@code /users/{userId}/bookmarks}: such a route would be permanently {@code 403} for every id but one, which
 * is an endpoint that exists only to be refused.
 */
@RestController
@RequestMapping("/api/v1")
public class BookmarkController {

    private final BookmarkService bookmarks;

    public BookmarkController(BookmarkService bookmarks) {
        this.bookmarks = bookmarks;
    }

    // ------------------------------------------------------------------ write

    /**
     * Saves a post, or re-files one already saved.
     *
     * <p>{@code PUT} and idempotent. A double tap or a retried request is a normal way to arrive here twice, and
     * answering {@code 409} would make a client show an error for something that already worked. The response
     * says whether this call was the one that created it.
     */
    @PutMapping("/posts/{postId}/bookmark")
    @RequiresPermission(Permission.POSTS_BOOKMARK_WRITE_OWN)
    public BookmarkService.Saved save(@PathVariable UUID postId,
                                      @Valid @RequestBody(required = false) SaveRequest request) {
        return bookmarks.save(CurrentPrincipal.require(), postId,
                request == null ? null : request.collection(),
                request != null && Boolean.TRUE.equals(request.preserveExisting()));
    }

    /**
     * Removes a bookmark.
     *
     * <p>Also idempotent, and deliberately ungated: you may always unsave, including a post that has since been
     * deleted or hidden from you. Requiring the post to still be visible would trap entries in the list exactly
     * when a user most wants them gone.
     */
    @DeleteMapping("/posts/{postId}/bookmark")
    @RequiresPermission(Permission.POSTS_BOOKMARK_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void remove(@PathVariable UUID postId) {
        bookmarks.remove(CurrentPrincipal.require(), postId);
    }

    // ------------------------------------------------------------------ read

    /**
     * The caller's saved posts, newest saved first.
     *
     * <p>Every entry is re-gated on read, so a post whose author narrowed its audience, deleted it, or blocked
     * the saver stops appearing without any row having to be purged. A page can therefore be shorter than the
     * requested limit while more pages remain — the cursor is authoritative, not the item count.
     *
     * @param collection omit for every collection; send an empty value for the default, unlabelled one
     */
    @GetMapping("/bookmarks")
    @RequiresPermission(Permission.POSTS_BOOKMARK_WRITE_OWN)
    public Page<PostView> list(@RequestParam(name = "collection", required = false) String collection,
                               @RequestParam(name = "limit", required = false) Integer limit,
                               @RequestParam(name = "cursor", required = false) String cursor) {
        return bookmarks.list(CurrentPrincipal.require(), collection, limit, cursor);
    }

    /** The caller's collections with a count each. The unlabelled default appears with a null name. */
    @GetMapping("/bookmarks/collections")
    @RequiresPermission(Permission.POSTS_BOOKMARK_WRITE_OWN)
    public List<BookmarkService.CollectionView> collections() {
        return bookmarks.collections(CurrentPrincipal.require());
    }

    /** How many posts the caller has saved, for a badge. */
    @GetMapping("/bookmarks/count")
    @RequiresPermission(Permission.POSTS_BOOKMARK_WRITE_OWN)
    public CountResponse count() {
        return new CountResponse(bookmarks.count(CurrentPrincipal.require()));
    }

    /**
     * Renames a collection.
     *
     * <p>{@code POST} rather than {@code PATCH} on a collection resource, because a collection is not a resource
     * here — it is a label on bookmark rows, so there is no {@code /bookmarks/collections/{name}} to address.
     * Modelling one would imply create and delete endpoints for something that comes into existence by being
     * typed and vanishes when its last bookmark moves.
     */
    @PostMapping("/bookmarks/collections/rename")
    @RequiresPermission(Permission.POSTS_BOOKMARK_WRITE_OWN)
    public RenamedResponse rename(@Valid @RequestBody RenameRequest request) {
        return new RenamedResponse(
                bookmarks.renameCollection(CurrentPrincipal.require(), request.from(), request.to()));
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param collection null or blank files it under the default collection (legacy behavior)
     * @param preserveExisting true saves into the default only when absent, otherwise keeps the existing
     *                         collection; collection must be omitted or null
     */
    public record SaveRequest(@Size(max = BookmarkEntity.COLLECTION_MAX) String collection,
                              Boolean preserveExisting) {
    }

    public record RenameRequest(
            @NotBlank @Size(max = BookmarkEntity.COLLECTION_MAX) String from,
            @NotBlank @Size(max = BookmarkEntity.COLLECTION_MAX) String to
    ) {
    }

    public record CountResponse(long saved) {
    }

    public record RenamedResponse(int moved) {
    }
}
