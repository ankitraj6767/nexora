package com.nexora.search.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.search.api.PeopleSearchPage;
import com.nexora.search.domain.PeopleSearchContinuationService;
import com.nexora.search.domain.SearchFilters;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** Additive authenticated continuation; the existing bounded anonymous searches are unchanged. */
@RestController
@RequestMapping("/api/v1/search")
public class PeopleSearchPageController {
    private final PeopleSearchContinuationService search;

    public PeopleSearchPageController(PeopleSearchContinuationService search) {
        this.search = search;
    }

    @GetMapping("/users/page")
    @RequiresPermission(Permission.USERS_PROFILE_READ_PUBLIC)
    public PeopleSearchPage peopleSearchPage(@RequestParam("q") String query,
            @RequestParam(name = "limit", defaultValue = "20") int limit,
            @RequestParam(name = "verified", required = false) Boolean verified,
            @RequestParam(name = "kind", required = false) String kind,
            @RequestParam(name = "cursor", required = false) String cursor) {
        return search.read(CurrentPrincipal.require(), query, limit,
                SearchFilters.PeopleFilters.parse(verified, kind, false), false, cursor);
    }

    @GetMapping("/creators/page")
    @RequiresPermission(Permission.USERS_PROFILE_READ_PUBLIC)
    public PeopleSearchPage creatorSearchPage(@RequestParam("q") String query,
            @RequestParam(name = "limit", defaultValue = "20") int limit,
            @RequestParam(name = "verified", required = false) Boolean verified,
            @RequestParam(name = "kind", required = false) String kind,
            @RequestParam(name = "cursor", required = false) String cursor) {
        return search.read(CurrentPrincipal.require(), query, limit,
                SearchFilters.PeopleFilters.parse(verified, kind, true), true, cursor);
    }
}
