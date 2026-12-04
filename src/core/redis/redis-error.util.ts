/**
 * @file redis-error.util.ts
 * @description Classifies and translates availability failures from ioredis and node-redis.
 */

import {
    ClientClosedError,
    ClientOfflineError,
    ConnectionTimeoutError,
    DisconnectsClientError,
    ErrorReply,
    SocketClosedUnexpectedlyError,
    SocketTimeoutError,
    TimeoutError,
} from 'redis';
import {
    DependencyUnavailableException,
    DependencyUnavailableMessage,
    ExceptionKind,
    isExceptionOfKind,
} from 'src/shared/exception';

/**
 * Transport error codes for standalone Redis connections.
 */
const CONNECTION_FAILURE_CODES: ReadonlySet<string> = new Set([
    'ECONNREFUSED',
    'ECONNRESET',
    'ENOTFOUND',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'ETIMEDOUT',
    'EAI_AGAIN',
    'EPIPE',
]);

/**
 * Known textual transport failures produced by ioredis in this implementation.
 */
const CONNECTION_FAILURE_MESSAGES: ReadonlySet<string> = new Set([
    'Connection is closed.',
    'Command timed out',
    "Stream isn't writeable and enableOfflineQueue options is false",
]);

/**
 * Identifies driver errors decoded from Redis server replies.
 *
 * @param error The current error in the cause chain
 * @returns Whether the error represents a server reply
 */
function isRedisServerReply(error: Error): boolean {
    // Node-redis replies inherit the name 'Error', which also identifies plain ioredis errors.
    return error.name === 'ReplyError' || error instanceof ErrorReply;
}

/**
 * Recognizes transport failures and explicit temporary server unavailability through the cause chain.
 * Unknown, authentication, command and Lua errors remain unchanged.
 *
 * @param error The original driver failure
 * @returns Whether Redis is temporarily unavailable
 */
export function isRedisUnavailable(error: unknown): boolean {
    for (let current = error; current instanceof Error; current = current.cause) {
        if (isRedisServerReply(current)) {
            if (
                current.message === 'ERR max number of clients reached' ||
                /^(OOM|LOADING|BUSY|TRYAGAIN|CLUSTERDOWN|MASTERDOWN)\b/.test(current.message)
            ) {
                return true;
            }

            continue;
        }

        const code = (current as NodeJS.ErrnoException).code;

        if (typeof code === 'string' && CONNECTION_FAILURE_CODES.has(code)) {
            return true;
        }

        if (
            current instanceof ClientClosedError ||
            current instanceof ClientOfflineError ||
            current instanceof ConnectionTimeoutError ||
            current instanceof DisconnectsClientError ||
            current instanceof SocketClosedUnexpectedlyError ||
            current instanceof SocketTimeoutError ||
            current instanceof TimeoutError
        ) {
            return true;
        }

        if (
            current.name === 'MaxRetriesPerRequestError' ||
            (current.name === 'Error' && CONNECTION_FAILURE_MESSAGES.has(current.message)) ||
            (current.name === 'AbortError' && current.message === 'Command aborted due to connection close')
        ) {
            return true;
        }
    }

    return false;
}

/**
 * Maps recognized Redis availability failures at ports that require Redis to complete the operation.
 *
 * @param error Redis operation failure.
 * @returns A dependency-unavailable exception retaining the original cause, or the original failure.
 */
export function translateRedisFailure(error: unknown): unknown {
    if (isExceptionOfKind(error, ExceptionKind.DEPENDENCY_UNAVAILABLE) || !isRedisUnavailable(error)) {
        return error;
    }

    return new DependencyUnavailableException(DependencyUnavailableMessage.DEFAULT, { cause: error });
}
