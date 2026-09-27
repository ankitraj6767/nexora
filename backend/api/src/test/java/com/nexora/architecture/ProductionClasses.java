package com.nexora.architecture;

import com.tngtech.archunit.core.domain.JavaClasses;
import com.tngtech.archunit.core.importer.ClassFileImporter;
import com.tngtech.archunit.core.importer.ImportOption;

/**
 * One import of the production classes, shared by every architecture test.
 *
 * <p>Each architecture test used to run its own {@code new ClassFileImporter().importPackages("com.nexora")} in a
 * {@code @BeforeAll} and hold the result in a static field. A static field stays reachable for the life of the
 * surefire fork, so six test classes meant six complete copies of the codebase's class graph on the heap at once.
 * That grew with every module until the fork died with {@code OutOfMemoryError} inside the importer — a failure
 * that names ArchUnit rather than the cause, and that raising {@code -Xmx} would only postpone to the next module.
 *
 * <p>The import is immutable and every test reads it without modifying it, so sharing it changes no assertion.
 * Initialised lazily by the holder idiom, which is thread-safe without locking should surefire ever run classes
 * in parallel.
 */
final class ProductionClasses {

    private ProductionClasses() {
    }

    private static final class Holder {
        private static final JavaClasses CLASSES = new ClassFileImporter()
                .withImportOption(ImportOption.Predefined.DO_NOT_INCLUDE_TESTS)
                .importPackages("com.nexora");
    }

    static JavaClasses get() {
        return Holder.CLASSES;
    }
}
