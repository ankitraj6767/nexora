package com.nexora.platform.security;

import java.lang.annotation.Documented;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/**
 * Declares the ABAC guards a handler requires.
 *
 * <p>Guards compose with <b>AND</b> and are evaluated in declaration order. Order does not change the
 * outcome, but it does change which denial reason is recorded — so relationship guards
 * ({@code NotBlockedBy}) are declared first, matching the visibility algorithm's ordering
 * ({@code PRIVACY_MODEL.md} §3.1) and keeping the logged reason accurate.
 *
 * <p>Guard classes are resolved as Spring beans, so a guard may inject repositories and other
 * modules' {@code api} services. It may not write ({@code GuardPurityArchTest}).
 *
 * <pre>{@code
 * @GetMapping("/{postId}")
 * @RequiresPermission(Permission.POSTS_POST_READ)
 * @RequiresGuard({ NotBlockedBy.class, AudiencePermits.class, SafetyLabelPermits.class })
 * PostResponse read(@PathVariable UUID postId) { … }
 * }</pre>
 */
@Target({ElementType.METHOD, ElementType.TYPE})
@Retention(RetentionPolicy.RUNTIME)
@Documented
public @interface RequiresGuard {

    @SuppressWarnings("rawtypes")
    Class<? extends Guard>[] value();
}
