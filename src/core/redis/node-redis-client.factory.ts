/**
 * @file node-redis-client.factory.ts
 * @description Creates node-redis clients with offline queueing disabled.
 */

import { ConfigService } from '@nestjs/config';
import { createClient, type RedisClientType } from 'redis';

/**
 * Creates an unconnected client; its concern owns startup and shutdown.
 *
 * @param configService Validated application configuration.
 * @param env.host Configuration key for the Redis hostname or IP address.
 * @param env.port Configuration key for the Redis TCP port.
 * @param env.password Configuration key for the Redis password; an empty value disables authentication.
 * @param env.tls Configuration key controlling TLS for this connection.
 * @param env.connectTimeout Configuration key for the connection timeout in seconds.
 * @returns A client that never queues offline work or replays unacknowledged commands on reconnect.
 */
export function createNodeRedisClient(
    configService: ConfigService,
    env: {
        readonly host: string;
        readonly port: string;
        readonly password: string;
        readonly tls: string;
        readonly connectTimeout: string;
    },
): RedisClientType {
    const password = configService.getOrThrow<string>(env.password),
        redis = createClient({
            // On disconnect, node-redis flushes both unsent and unacknowledged commands.
            disableOfflineQueue: true,
            ...(password ? { password } : {}),
            socket: {
                host: configService.getOrThrow<string>(env.host),
                port: configService.getOrThrow<number>(env.port),
                connectTimeout: configService.getOrThrow<number>(env.connectTimeout) * 1000,
                ...(configService.getOrThrow<boolean>(env.tls) ? { tls: true as const } : {}),
            },
        });

    // node-redis requires an error listener during background reconnection.
    redis.on('error', () => {});

    return redis;
}
