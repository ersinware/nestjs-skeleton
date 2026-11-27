/**
 * @file node-redis-error.util.spec.ts
 * @description Known node-redis outage classification without masking configuration and programming failures.
 */

import {
    AbortError,
    ClientClosedError,
    ClientOfflineError,
    ConnectionTimeoutError,
    DisconnectsClientError,
    ErrorReply,
    SocketClosedUnexpectedlyError,
    SocketTimeoutError,
    TimeoutError,
} from 'redis';
import { isNodeRedisUnavailable } from 'src/core/redis/node-redis-error.util';
import { describe, expect, it } from 'vitest';

describe('isNodeRedisUnavailable', () => {
    it.each([
        new ClientClosedError(),
        new ClientOfflineError(),
        new ConnectionTimeoutError(),
        new DisconnectsClientError(),
        new SocketClosedUnexpectedlyError(),
        new SocketTimeoutError(100),
        new TimeoutError(),
        new AbortError(),
        new ErrorReply('OOM command not allowed'),
        new ErrorReply('LOADING Redis is loading'),
        new ErrorReply('BUSY Redis is busy'),
        new ErrorReply('TRYAGAIN retry'),
        new ErrorReply('CLUSTERDOWN cluster down'),
        new ErrorReply('MASTERDOWN master down'),
        new ErrorReply('ERR max number of clients reached'),
    ])('recognizes %s through nested causes', (error) => {
        expect(isNodeRedisUnavailable(new Error('wrapper', { cause: error }))).toBe(true);
    });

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
            isNodeRedisUnavailable(
                new Error('Write failed.', {
                    cause: new Error('Redis command failed.', {
                        cause: Object.assign(new Error('Connection failed.'), { code }),
                    }),
                }),
            ),
        ).toBe(true);
    });

    it.each([
        undefined,
        null,
        'ECONNRESET',
        { code: 'ECONNRESET' },
        new Error('unknown'),
        Object.assign(new Error('Permission denied.'), { code: 'EACCES' }),
        new Error('LOADING Redis is loading'),
        new Error('Redis command failed.', { cause: { code: 'ECONNRESET' } }),
        new ErrorReply('WRONGPASS bad password'),
        new ErrorReply('NOPERM forbidden'),
        new ErrorReply('ERR Error running script'),
        new ErrorReply('NOSCRIPT No matching script'),
        new ErrorReply('WRONGTYPE invalid value'),
        new ErrorReply('BUSYKEY Target key name already exists'),
        new ErrorReply('ERR max number of clients reached with an unexpected suffix'),
    ])('does not mask %s as an outage', (error) => {
        expect(isNodeRedisUnavailable(error)).toBe(false);
    });
});
