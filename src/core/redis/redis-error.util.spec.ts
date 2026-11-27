/**
 * @file redis-error.util.spec.ts
 * @description Verifies which ioredis failures qualify as Redis unavailability.
 */

import { isRedisUnavailable } from 'src/core/redis/redis-error.util';
import { describe, expect, it } from 'vitest';

describe('isRedisUnavailable', () => {
    it.each([
        'ECONNREFUSED',
        'ECONNRESET',
        'ENOTFOUND',
        'EHOSTUNREACH',
        'ENETUNREACH',
        'ETIMEDOUT',
        'EAI_AGAIN',
        'EPIPE',
    ])('recognizes transport code %s through multiple causes', (code) => {
        expect(
            isRedisUnavailable(
                new Error('Write failed.', {
                    cause: new Error('Redis command failed.', {
                        cause: Object.assign(new Error('Connection failed.'), { code }),
                    }),
                }),
            ),
        ).toBe(true);
    });

    it.each([
        'Connection is closed.',
        'Command timed out',
        "Stream isn't writeable and enableOfflineQueue options is false",
    ])('recognizes the ioredis transport message %s', (message) => {
        expect(isRedisUnavailable(new Error(message))).toBe(true);
    });

    it('recognizes the ioredis retry exhaustion error', () => {
        expect(
            isRedisUnavailable(
                Object.assign(new Error('Maximum retries per request reached.'), { name: 'MaxRetriesPerRequestError' }),
            ),
        ).toBe(true);
    });

    it.each([
        'LOADING Redis is loading the dataset in memory',
        'BUSY Redis is busy running a script',
        'TRYAGAIN Multiple keys request during rehashing of slot',
        'CLUSTERDOWN The cluster is down',
        'MASTERDOWN Link with master is down',
        'ERR max number of clients reached',
    ])('recognizes the temporary server reply %s', (message) => {
        expect(isRedisUnavailable(Object.assign(new Error(message), { name: 'ReplyError' }))).toBe(true);
    });

    it.each([
        'WRONGPASS bad password',
        'NOPERM forbidden',
        'WRONGTYPE invalid value',
        'NOSCRIPT No matching script',
        'ERR Error running script',
        'BUSYKEY Target key name already exists',
        'OOM command not allowed',
        'ERR max number of clients reached with an unexpected suffix',
        'Command timed out',
    ])('does not mask the non-outage reply %s', (message) => {
        expect(
            isRedisUnavailable(
                new Error('Redis command failed.', {
                    cause: Object.assign(new Error(message), { name: 'ReplyError' }),
                }),
            ),
        ).toBe(false);
    });

    it.each([
        undefined,
        null,
        'ECONNRESET',
        { code: 'ECONNRESET' },
        Object.assign(new Error('Permission denied.'), { code: 'EACCES' }),
        new Error('LOADING Redis is loading the dataset in memory'),
        new Error('Almost recognized: Command timed out'),
        new Error('Redis command failed.', { cause: { code: 'ECONNRESET' } }),
    ])('does not mask an unknown error or non-Error value (%s)', (error) => {
        expect(isRedisUnavailable(error)).toBe(false);
    });
});
