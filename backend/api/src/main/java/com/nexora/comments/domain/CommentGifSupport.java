package com.nexora.comments.domain;

import com.nexora.comments.api.CommentGifCapability;
import com.nexora.media.api.MediaAccess;
import com.nexora.media.api.MediaView;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.sql.init.dependency.DependsOnDatabaseInitialization;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.Collection;
import java.util.Map;
import java.util.UUID;

/**
 * New GIF writes are default-off until compatible client and server rollout and actual V1095 schema proof.
 * Reads of existing attached GIFs remain available when the write switch is turned off.
 */
@Component
@DependsOnDatabaseInitialization
public class CommentGifSupport implements CommentGifCapability {
    private static final Logger log = LoggerFactory.getLogger(CommentGifSupport.class);
    private final MediaAccess media;
    private final boolean available;

    @Autowired
    public CommentGifSupport(MediaAccess media, JdbcTemplate jdbc,
                             @Value("${NEXORA_GIF_COMMENTS_ENABLED:false}") boolean optedIn) {
        this(media, optedIn && schemaReady(jdbc));
    }

    private CommentGifSupport(MediaAccess media, boolean available) {
        this.media = media;
        this.available = available;
    }

    /** Existing text-only unit fixtures have no media module; accessing GIFs there is an explicit failure. */
    static CommentGifSupport textOnlyFixture() {
        return new CommentGifSupport(null, false);
    }

    @Override
    public boolean available() {
        return available;
    }

    void requireEnabled(UUID assetId) {
        if (assetId != null && !available) {
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE, "GIF comments aren't available on this deployment.");
        }
    }

    void claim(UUID owner, UUID comment, UUID asset) {
        requireEnabled(asset);
        if (!media.claimReadyCommentGif(owner, comment, asset)) {
            throw NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND);
        }
    }

    Map<UUID, MediaView> render(Collection<MediaAccess.CommentGifRef> refs) {
        if (refs.isEmpty()) return Map.of();
        if (media == null) throw new IllegalStateException("GIF rendering requires the media module");
        return media.renderReadyCommentGifs(refs);
    }

    void release(UUID owner, UUID comment, UUID asset) {
        if (media == null) throw new IllegalStateException("GIF release requires the media module");
        media.releaseCommentGif(owner, comment, asset);
    }

    private static boolean schemaReady(JdbcTemplate jdbc) {
        try {
            boolean ready = Boolean.TRUE.equals(jdbc.queryForObject("""
                    SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
                                   WHERE a.attrelid = pg_catalog.to_regclass('comments_comment')
                                     AND NOT a.attisdropped AND a.attname = 'gif_media_id'
                                     AND a.atttypid = 'uuid'::regtype AND NOT a.attnotnull)
                       AND EXISTS (SELECT 1 FROM pg_catalog.pg_index i
                                   WHERE i.indrelid = pg_catalog.to_regclass('comments_comment')
                                     AND i.indexrelid = pg_catalog.to_regclass('comments_comment_gif_media_unique')
                                     AND i.indisready AND i.indisvalid AND i.indisunique AND i.indnkeyatts = 1
                                     AND pg_catalog.pg_get_indexdef(i.indexrelid,1,true) = 'gif_media_id'
                                     AND pg_catalog.pg_get_expr(i.indpred,i.indrelid) = '(gif_media_id IS NOT NULL)')
                    """, Boolean.class));
            if (!ready) log.warn("GIF comment creation disabled: required attachment schema is not verified");
            return ready;
        } catch (DataAccessException e) {
            log.warn("GIF comment creation disabled: attachment schema check unavailable");
            return false;
        }
    }
}
