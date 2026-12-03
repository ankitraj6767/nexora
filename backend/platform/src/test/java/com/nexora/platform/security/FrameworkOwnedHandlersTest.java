package com.nexora.platform.security;

import org.junit.jupiter.api.Test;
import org.springframework.boot.webmvc.autoconfigure.error.AbstractErrorController;
import org.springframework.boot.webmvc.autoconfigure.error.BasicErrorController;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class FrameworkOwnedHandlersTest {

    @Test
    void recognizesOnlyTheMovedBootDefaultErrorController() {
        assertTrue(FrameworkOwnedHandlers.isFrameworkOwned(BasicErrorController.class));
        assertFalse(FrameworkOwnedHandlers.isFrameworkOwned(AbstractErrorController.class));
        assertFalse(FrameworkOwnedHandlers.isFrameworkOwned(FrameworkOwnedHandlersTest.class));
    }
}
