package com.nexora.auth.api;

/**
 * Which third-party sign-in methods this deployment offers, for the client configuration endpoint.
 *
 * <p>A port so {@code meta} can report it without reaching into {@code auth}'s internals. Each answer is derived
 * from whether the provider's credentials are actually configured, never from a hand-set flag that could disagree.
 */
public interface SignInMethods {

    boolean googleSignIn();

    boolean appleSignIn();
}
