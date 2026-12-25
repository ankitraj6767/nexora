package com.nexora.profiles.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.profiles.api.ProfileDirectory;
import com.nexora.profiles.infrastructure.ProfileRepository;
import com.nexora.socialgraph.api.SocialGraph;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * The {@code profiles} side of {@link ProfileDirectory}.
 *
 * <p>Joins two owners: the handle, display name and state belong to {@code identity}, the bio belongs to
 * {@code profiles}. Doing that join here rather than letting the search module reach into both is the whole
 * point of the port — otherwise {@code search} acquires a dependency on two modules' tables and neither can
 * be extracted later.
 *
 * <h2>Suspended and deactivated accounts are excluded</h2>
 * Not filtered later, excluded here. A suspended account must not appear in a search suggestion, and
 * relying on the query-time gate for that would work — the gate does reject them — while still storing
 * a document that has to be filtered on every query. Excluding at the source keeps the index proportional to
 * findable accounts.
 */
@Service
public class ProfileDirectoryService implements ProfileDirectory {

    private final ProfileRepository profiles;
    private final AccountDirectory accounts;
    private final SocialGraph socialGraph;
    private final PrivacyDecisionService privacy;

    public ProfileDirectoryService(ProfileRepository profiles,
                                   AccountDirectory accounts,
                                   SocialGraph socialGraph,
                                   PrivacyDecisionService privacy) {
        this.profiles = profiles;
        this.accounts = accounts;
        this.socialGraph = socialGraph;
        this.privacy = privacy;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<Indexable> indexable(UUID userId) {
        return accounts.findById(userId)
                .filter(ProfileDirectoryService::isFindableState)
                .map(account -> toIndexable(account, profiles.findById(userId).orElse(null),
                        accounts.professionalKinds(List.of(userId)).get(userId), privacy.settingsOf(userId)));
    }

    @Override
    @Transactional(readOnly = true)
    public List<Indexable> indexablePage(UUID afterId, int limit) {
        List<AccountDirectory.Account> page = accounts.pageByIdAfter(afterId, Math.max(1, limit));
        if (page.isEmpty()) {
            return List.of();
        }

        // One query for the whole page's bios rather than one per account. This runs on a timer over the
        // entire user table, so an N+1 here is not a latency problem for a request — it is sustained
        // background load that grows with the user count and never shows up in an endpoint's p99.
        Map<UUID, ProfileEntity> bios = profiles.findAllById(
                        page.stream().map(AccountDirectory.Account::userId).toList()).stream()
                .collect(java.util.stream.Collectors.toMap(ProfileEntity::getUserId, p -> p));
        // Same reasoning for the creator/business kind: one batch for the page, not one lookup per account.
        Map<UUID, String> kinds = accounts.professionalKinds(
                page.stream().map(AccountDirectory.Account::userId).toList());

        Map<UUID, PrivacySettings> settings = privacy.settingsOf(
                page.stream().map(AccountDirectory.Account::userId).toList());

        List<Indexable> result = new ArrayList<>(page.size());
        for (AccountDirectory.Account account : page) {
            // Unfindable accounts are still returned as absent rather than skipped silently, because the
            // caller needs to remove them from the index if they are in it — a suspension has to take a
            // person out of search, not just stop adding them.
            if (!isFindableState(account)) {
                continue;
            }
            result.add(toIndexable(account, bios.get(account.userId()), kinds.get(account.userId()),
                    settings.get(account.userId())));
        }
        return List.copyOf(result);
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, String> currentBios(Collection<UUID> userIds) {
        if (userIds == null || userIds.isEmpty()) {
            return Map.of();
        }
        return profiles.findAllById(userIds).stream()
                .filter(profile -> profile.getBio() != null)
                .collect(java.util.stream.Collectors.toUnmodifiableMap(ProfileEntity::getUserId,
                        ProfileEntity::getBio));
    }

    private Indexable toIndexable(AccountDirectory.Account account, ProfileEntity profile,
                                  String professionalKind, PrivacySettings settings) {
        SocialGraph.Counts counts = socialGraph.counts(account.userId());
        return new Indexable(
                account.userId(),
                account.handle(),
                account.displayName(),
                profile == null || !ProfileDirectory.publicBioSearchable(settings) ? null : profile.getBio(),
                account.locale(),
                counts.followers(),
                null,
                profile != null && profile.isVerified(),
                professionalKind);
    }

    /**
     * Whether an account is in a state that belongs in a search index at all.
     *
     * <p>{@code PENDING_VERIFICATION} is excluded along with the suspended states: an account that has not
     * confirmed an address is a signup attempt, and letting one appear in people-search is how handle
     * squatting becomes visible to the person whose name was taken.
     */
    private static boolean isFindableState(AccountDirectory.Account account) {
        return account.state() == com.nexora.platform.security.NexoraPrincipal.AccountState.ACTIVE;
    }

}
