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
 * @param env.connectTimeout Configuration key for the connection timeout in seconds.
 * @param env.keepAlive Configuration key for the TCP keep-alive initial delay in seconds.
 * @returns A client that never queues offline work or replays unacknowledged commands on reconnect.
 */
export function createNodeRedisClient(
    configService: ConfigService,
    env: {
        readonly host: string;
        readonly port: string;
        readonly connectTimeout: string;
        readonly keepAlive: string;
    },
): RedisClientType {
    const redis = createClient({
        // On disconnect, node-redis flushes both unsent and unacknowledged commands.
        disableOfflineQueue: true,
        socket: {
            host: configService.getOrThrow<string>(env.host),
            port: configService.getOrThrow<number>(env.port),
            connectTimeout: configService.getOrThrow<number>(env.connectTimeout) * 1000,
            keepAlive: true,
            keepAliveInitialDelay: configService.getOrThrow<number>(env.keepAlive) * 1000,
        },
    });

    // node-redis requires an error listener during background reconnection.
    redis.on('error', () => {});

    return redis;
}
