/**
 * @file cache-connection.token.ts
 * @description Dependency injection token for the raw Redis connection backing the cache concern.
 */

/**
 * Dependency injection token representing the configured raw {@link Redis} connection of the cache concern.
 * Internal wiring: only the cache adapters inject it — consumers reach Redis through the ports.
 */
export const TOKEN_CACHE_CONNECTION = Symbol();
