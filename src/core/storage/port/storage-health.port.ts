/**
 * @file storage-health.port.ts
 * @description Contract for checking access to the configured object storage bucket.
 */

/**
 * Dependency injection token representing the {@link IStorageHealthPort} contract.
 */
export const TOKEN_STORAGE_HEALTH_PORT = Symbol();

/**
 * Outbound port for checking access to object storage.
 */
export interface IStorageHealthPort {
    /**
     * Verifies access to the configured bucket with a read-only request.
     *
     * @throws {Error} The raw client error when the check fails.
     */
    ping(): Promise<void>;
}
