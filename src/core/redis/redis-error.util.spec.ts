/**
 * @file redis-error.util.spec.ts
 * @description Verifies which failures qualify as Redis unavailability across both drivers.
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
import { isRedisUnavailable, translateRedisFailure } from 'src/core/redis/redis-error.util';
import { ExceptionKind } from 'src/shared/exception';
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

    it('recognizes an ioredis command aborted by a connection close', () => {
        expect(
            isRedisUnavailable(
                Object.assign(new Error('Command aborted due to connection close'), { name: 'AbortError' }),
            ),
        ).toBe(true);
    });

    it.each([
        new ClientClosedError(),
        new ClientOfflineError(),
        new ConnectionTimeoutError(),
        new DisconnectsClientError(),
        new SocketClosedUnexpectedlyError(),
        new SocketTimeoutError(100),
        new TimeoutError(),
    ])('recognizes the node-redis transport failure %s through its cause', (error) => {
        expect(isRedisUnavailable(new Error('Redis command failed.', { cause: error }))).toBe(true);
    });

    it.each([
        'LOADING Redis is loading the dataset in memory',
        'BUSY Redis is busy running a script',
        'TRYAGAIN Multiple keys request during rehashing of slot',
        'CLUSTERDOWN The cluster is down',
        'MASTERDOWN Link with master is down',
        'ERR max number of clients reached',
        'OOM command not allowed',
    ])('recognizes the temporary server reply %s', (message) => {
        expect(isRedisUnavailable(Object.assign(new Error(message), { name: 'ReplyError' }))).toBe(true);
        expect(isRedisUnavailable(new ErrorReply(message))).toBe(true);
    });

    it.each([
        'WRONGPASS bad password',
        'NOPERM forbidden',
        'WRONGTYPE invalid value',
        'NOSCRIPT No matching script',
        'ERR Error running script',
        'BUSYKEY Target key name already exists',
        'ERR max number of clients reached with an unexpected suffix',
    ])('does not mask the non-outage reply %s', (message) => {
        expect(
            isRedisUnavailable(
                new Error('Redis command failed.', {
                    cause: Object.assign(new Error(message), { name: 'ReplyError' }),
                }),
            ),
        ).toBe(false);
        expect(isRedisUnavailable(new ErrorReply(message))).toBe(false);
    });

    it('recognizes a transport failure beneath a server reply without an outage code', () => {
        expect(
            isRedisUnavailable(
                Object.assign(new ErrorReply('ERR command failed'), {
                    cause: new SocketClosedUnexpectedlyError(),
                }),
            ),
        ).toBe(true);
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

describe('translateRedisFailure', () => {
    it('maps a required operation failure and retains the original rejection', () => {
        const error = new Error('Redis write failed.', { cause: new ErrorReply('OOM command not allowed') });

        expect(translateRedisFailure(error)).toMatchObject({
            kind: ExceptionKind.DEPENDENCY_UNAVAILABLE,
            cause: error,
        });
    });

    it('propagates caller cancellation unchanged', () => {
        const error = new AbortError();

        expect(translateRedisFailure(error)).toBe(error);
    });

    it('preserves a server reply whose message matches an ioredis timeout', () => {
        const error = new ErrorReply('Command timed out');

        expect(isRedisUnavailable(error)).toBe(false);
        expect(translateRedisFailure(error)).toBe(error);
    });
});
