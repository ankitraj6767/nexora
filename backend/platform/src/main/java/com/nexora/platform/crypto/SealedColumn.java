package com.nexora.platform.crypto;

/**
 * A column holding {@link SecretBox} ciphertexts, declared by the module that owns the table.
 *
 * <p>Registered as a bean so {@link SecretReencryptionWorker} can re-seal every sealed value without
 * {@code platform} knowing any module's schema. A module that starts sealing a new column declares it here too,
 * or a key rotation leaves that column on the old key and retiring the key locks its rows.
 *
 * @param table       the table
 * @param idColumn    a unique, orderable key the worker pages over (keyset)
 * @param valueColumn the {@code bytea} column holding the envelope; never null
 */
public record SealedColumn(String table, String idColumn, String valueColumn) {

    public SealedColumn {
        for (String name : new String[]{table, idColumn, valueColumn}) {
            if (!isPlainIdentifier(name)) {
                throw new IllegalArgumentException("Not a plain SQL identifier: " + name);
            }
        }
    }

    /** The names are spliced into SQL, so they are held to {@code [a-z_][a-z0-9_]*} rather than trusted. */
    private static boolean isPlainIdentifier(String name) {
        if (name == null || name.isEmpty() || name.length() > 63) {
            return false;
        }
        for (int i = 0; i < name.length(); i++) {
            char c = name.charAt(i);
            boolean ok = (c >= 'a' && c <= 'z') || c == '_' || (i > 0 && c >= '0' && c <= '9');
            if (!ok) {
                return false;
            }
        }
        return true;
    }

    @Override
    public String toString() {
        return table + "." + valueColumn;
    }
}
