package com.nexora.identity.domain;

import com.nexora.identity.api.RolePermissions;
import com.nexora.identity.infrastructure.UserRepository;
import com.nexora.identity.infrastructure.UserRoleRepository;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.PrincipalLoader;
import com.nexora.platform.security.Role;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * Resolves the caller's identity, roles and permissions from the database on every request.
 *
 * <p>This is the mechanism behind {@code adr/0007}: the JWT carries no role and no permission claim,
 * so authorization state is never stale by more than the cache TTL. A suspension, a role revocation or
 * a staff offboarding therefore takes effect in about 30 seconds instead of waiting out a token.
 *
 * <h2>The cache, and why it is only a latency optimisation</h2>
 * Redis holds a compact serialisation of the principal for 30 seconds. On a miss — or on any Redis
 * failure — the load falls through to PostgreSQL. That is the {@code adr/0003} contract: Redis being
 * unavailable makes this slower, never wrong. The cache is invalidated eagerly on role grant, role
 * revocation and account-state change, so the TTL is a backstop rather than the primary mechanism.
 *
 * <h2>What is deliberately not cached</h2>
 * The {@code amr} (how this session authenticated) comes from the token, not from here, because it
 * describes a session rather than an account. {@code lastStepUpAt} is read fresh from the session row:
 * caching it would let a step-up appear valid for up to 30 seconds after it should have lapsed, and
 * step-up exists precisely for the actions where that matters.
 */
@Service
public class PrincipalLoaderImpl implements PrincipalLoader {

    private static final Logger log = LoggerFactory.getLogger(PrincipalLoaderImpl.class);
    private static final String CACHE_PREFIX = "nexora:v1:principal:";
    private static final String FIELD_SEPARATOR = "\u001f";
    private static final String LIST_SEPARATOR = ",";

    private final UserRepository users;
    private final UserRoleRepository roles;
    private final SessionLookup sessions;
    private final StringRedisTemplate redis;
    private final Clock clock;
    private final java.time.Duration cacheTtl;

    public PrincipalLoaderImpl(UserRepository users,
                               UserRoleRepository roles,
                               SessionLookup sessions,
                               StringRedisTemplate redis,
                               Clock clock,
                               NexoraProperties properties) {
        this.users = users;
        this.roles = roles;
        this.sessions = sessions;
        this.redis = redis;
        this.clock = clock;
        this.cacheTtl = properties.jwt().principalCacheTtl();
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<NexoraPrincipal> load(UUID userId, UUID sessionId) {
        Instant now = clock.instant();

        // The session must still be live. Checked before anything else because a revoked
        // session should cost one lookup, not a full principal build.
        Optional<SessionLookup.SessionState> session = sessions.find(sessionId, userId);
        if (session.isEmpty()) {
            log.debug("Principal load rejected: session {} is not live", sessionId);
            return Optional.empty();
        }

        CachedPrincipal cached = readCache(userId);
        if (cached != null) {
            return Optional.of(cached.toPrincipal(sessionId, session.get().lastStepUpAt()));
        }

        Optional<UserEntity> maybeUser = users.findById(userId);
        if (maybeUser.isEmpty()) {
            // A valid token for an account that no longer exists. Deleted accounts have their
            // sessions revoked, so this is either a race during deletion or a forged subject.
            log.debug("Principal load rejected: user {} not found", userId);
            return Optional.empty();
        }

        UserEntity user = maybeUser.get();

        if (!user.getState().canAuthenticate()) {
            // BANNED or DELETED. A SUSPENDED account can still authenticate deliberately, so
            // that the appeal and export rights are usable (MODERATION_SYSTEM.md section 7).
            log.debug("Principal load rejected: user {} is in state {}", userId, user.getState());
            return Optional.empty();
        }

        Set<Role> activeRoles = roles.findActiveByUserId(userId, now).stream()
                .map(UserRoleEntity::getRole)
                .collect(Collectors.toUnmodifiableSet());

        // Every account holds USER. A row missing it would be a data bug, and defaulting here
        // means a repair migration cannot lock someone out of their own account.
        if (activeRoles.isEmpty()) {
            log.warn("User {} has no active role rows; defaulting to USER", userId);
            activeRoles = Set.of(Role.USER);
        }

        Set<String> permissions = RolePermissions.expand(activeRoles);

        CachedPrincipal toCache = new CachedPrincipal(
                userId,
                activeRoles,
                permissions,
                user.getState(),
                // Trust level is computed by the security module and cached separately. Until that
                // is wired, a verified account is T1 and an unverified one T0 - which is the
                // distinction the reach gate actually depends on.
                user.getState() == NexoraPrincipal.AccountState.ACTIVE
                        ? NexoraPrincipal.TrustLevel.T1
                        : NexoraPrincipal.TrustLevel.T0,
                user.getAgeBand() == null
                        ? NexoraPrincipal.AgeBand.ADULT_18_PLUS
                        : user.getAgeBand(),
                user.getLocale());

        writeCache(toCache);

        return Optional.of(toCache.toPrincipal(sessionId, session.get().lastStepUpAt()));
    }

    @Override
    public void invalidate(UUID userId) {
        try {
            redis.delete(CACHE_PREFIX + userId);
        } catch (RuntimeException e) {
            // A failed invalidation means stale roles for at most the TTL. Worth a warning
            // because it is the window in which a revocation has not taken effect.
            log.warn("Could not invalidate the principal cache for {}: {}", userId, e.getMessage());
        }
    }

    // ------------------------------------------------------------------ cache

    private CachedPrincipal readCache(UUID userId) {
        try {
            String raw = redis.opsForValue().get(CACHE_PREFIX + userId);
            return raw == null ? null : CachedPrincipal.deserialise(userId, raw);
        } catch (RuntimeException e) {
            // Fail open to the database. This is the adr/0003 contract in one line.
            log.debug("Principal cache unavailable, falling through to PostgreSQL: {}", e.getMessage());
            return null;
        }
    }

    private void writeCache(CachedPrincipal principal) {
        try {
            redis.opsForValue().set(CACHE_PREFIX + principal.userId(), principal.serialise(), cacheTtl);
        } catch (RuntimeException e) {
            log.debug("Could not write the principal cache: {}", e.getMessage());
        }
    }

    /**
     * The cacheable part of a principal.
     *
     * <p>Serialised as a delimited string rather than JSON: it is written and read on the hottest path
     * in the system, and a hand-rolled format for six fixed fields avoids a Jackson round trip per
     * request. The format is versioned by the {@code nexora:v1:} key prefix, so a change to it is a
     * key-prefix bump rather than a migration.
     */
    private record CachedPrincipal(
            UUID userId,
            Set<Role> roles,
            Set<String> permissions,
            NexoraPrincipal.AccountState state,
            NexoraPrincipal.TrustLevel trustLevel,
            NexoraPrincipal.AgeBand ageBand,
            String locale) {

        /** Field count of the current format. Bumped whenever a field is added below. */
        private static final int FIELD_COUNT = 6;

        String serialise() {
            return String.join(FIELD_SEPARATOR,
                    roles.stream().map(Role::name).collect(Collectors.joining(LIST_SEPARATOR)),
                    String.join(LIST_SEPARATOR, permissions),
                    state.name(),
                    trustLevel.name(),
                    ageBand.name(),
                    // Never null here: the column is NOT NULL, and a null would collapse the field
                    // count and make the entry unreadable rather than merely locale-less.
                    locale == null ? "" : locale);
        }

        static CachedPrincipal deserialise(UUID userId, String raw) {
            String[] parts = raw.split(FIELD_SEPARATOR, -1);
            if (parts.length != FIELD_COUNT) {
                // Treated as a miss rather than an error: an unreadable cache entry must never
                // deny a request.
                //
                // This is also what makes adding a field safe during a rolling deploy. An entry
                // written by the previous release has one fewer field, so a new instance reads it as a
                // miss and falls through to PostgreSQL — correct, slightly slower, and self-healing
                // within the 30 s TTL. The alternative, padding short entries with defaults, would
                // silently serve every account the default locale for the length of the deploy.
                return null;
            }
            Set<Role> roles = parts[0].isEmpty()
                    ? Set.of(Role.USER)
                    : java.util.Arrays.stream(parts[0].split(LIST_SEPARATOR))
                            .flatMap(name -> Role.parse(name).stream())
                            .collect(Collectors.toUnmodifiableSet());
            Set<String> permissions = parts[1].isEmpty()
                    ? Set.of()
                    : Set.of(parts[1].split(LIST_SEPARATOR));
            return new CachedPrincipal(
                    userId,
                    roles,
                    permissions,
                    NexoraPrincipal.AccountState.valueOf(parts[2]),
                    NexoraPrincipal.TrustLevel.valueOf(parts[3]),
                    NexoraPrincipal.AgeBand.valueOf(parts[4]),
                    parts[5].isEmpty() ? null : parts[5]);
        }

        NexoraPrincipal toPrincipal(UUID sessionId, Instant lastStepUpAt) {
            return new NexoraPrincipal(
                    userId,
                    sessionId,
                    roles,
                    permissions,
                    state,
                    trustLevel,
                    ageBand,
                    // Replaced by the token's amr in JwtAuthenticationFilter: how a session
                    // authenticated is a property of the session, not of the account.
                    Set.of(),
                    lastStepUpAt,
                    null,
                    locale);
        }
    }

    /**
     * The narrow session read this loader needs.
     *
     * <p>Declared here and implemented in {@code auth} so that {@code identity} does not depend on
     * {@code auth}'s internals — the dependency runs {@code auth → identity}, and inverting it for one
     * lookup would create a cycle ({@code MODULE_BOUNDARIES.md} §4).
     */
    public interface SessionLookup {

        Optional<SessionState> find(UUID sessionId, UUID userId);

        record SessionState(UUID sessionId, UUID userId, Instant lastStepUpAt) {
        }
    }
}
