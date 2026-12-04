/**
 * @file redis-client.factory.ts
 * @description Creates configured ioredis clients for the cache and session store.
 */

import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

/**
 * Creates a configured Redis client instance.
 *
 * @param configService The config service instance.
 * @param env.host Configuration key for the Redis hostname or IP address.
 * @param env.port Configuration key for the Redis TCP port.
 * @param env.password Configuration key for the Redis password; an empty value disables authentication.
 * @param env.tls Configuration key controlling TLS for this connection.
 * @param env.connectTimeout Configuration key for the connection timeout in seconds.
 * @param env.maxRetriesPerRequest Configuration key limiting retries for pending requests.
 * @param env.commandTimeout Configuration key for the command response timeout in seconds.
 * @param options.enableOfflineQueue Whether commands may queue before the connection is ready.
 * @param options.autoResendUnfulfilledCommands Whether unanswered commands may be replayed after reconnect.
 * @returns The initialized Redis client instance.
 */
export function createRedisClient(
    configService: ConfigService,
    env: {
        readonly host: string;
        readonly port: string;
        readonly password: string;
        readonly tls: string;
        readonly connectTimeout: string;
        readonly maxRetriesPerRequest: string;
        readonly commandTimeout: string;
    },
    options: {
        readonly enableOfflineQueue?: boolean;
        readonly autoResendUnfulfilledCommands?: boolean;
    } = {},
): Redis {
    const password = configService.getOrThrow<string>(env.password),
        redis = new Redis({
            ...options,
            host: configService.getOrThrow<string>(env.host),
            port: configService.getOrThrow<number>(env.port),
            ...(password ? { password } : {}),
            ...(configService.getOrThrow<boolean>(env.tls) ? { tls: {} } : {}),
            // App duration values are seconds; ioredis expects milliseconds.
            connectTimeout: configService.getOrThrow<number>(env.connectTimeout) * 1000,
            maxRetriesPerRequest: configService.getOrThrow<number>(env.maxRetriesPerRequest),
            commandTimeout: configService.getOrThrow<number>(env.commandTimeout) * 1000,
        });

    // ioredis writes unhandled error events directly to stderr.
    redis.on('error', () => {});

    return redis;
}
