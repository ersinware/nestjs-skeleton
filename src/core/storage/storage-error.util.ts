/**
 * @file storage-error.util.ts
 * @description Maps recognized storage failures to application exceptions.
 */

import {
    DependencyUnavailableException,
    DependencyUnavailableMessage,
    InvalidInputException,
    InvalidInputMessage,
    ResourceConflictException,
    ResourceConflictMessage,
    ResourceNotFoundException,
    ResourceNotFoundMessage,
    SystemException,
    toError,
    type ExceptionContext,
} from 'src/shared/exception';

/**
 * Node transport failures treated as storage outages.
 */
const CONNECTION_FAILURE_CODES: ReadonlySet<string> = new Set([
    'EAI_AGAIN',
    'ECONNREFUSED',
    'ECONNRESET',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'ENOTFOUND',
    'EPIPE',
    'ETIMEDOUT',
]);

/**
 * Provider fields needed to classify an unknown rejection.
 */
type StorageProviderError = {
    /**
     * Underlying transport or provider failure.
     */
    readonly cause?: unknown;

    /**
     * Provider error name.
     */
    readonly name?: unknown;

    /**
     * Node transport error code.
     */
    readonly code?: unknown;

    /**
     * HTTP response metadata when the provider answered.
     */
    readonly $metadata?: {
        /**
         * Provider response status.
         */
        readonly httpStatusCode?: unknown;
    };
};

/**
 * Recognizes storage availability failures in the SDK error or its cause chain.
 *
 * @param error SDK or transport rejection.
 * @returns Whether the operation failed due to storage unavailability.
 */
export function isStorageUnavailable(error: unknown): boolean {
    for (let current = error; typeof current === 'object' && current !== null; ) {
        const providerError = current as StorageProviderError;

        if (
            typeof providerError.name === 'string' &&
            ['CredentialsProviderError', 'NoSuchBucket', 'AbortError'].includes(providerError.name)
        ) {
            return false;
        }

        const status = providerError.$metadata?.httpStatusCode;

        if (status === 429 || (typeof status === 'number' && status >= 500)) {
            return true;
        }

        const { code } = providerError;

        if (
            (typeof code === 'string' && CONNECTION_FAILURE_CODES.has(code)) ||
            (typeof providerError.name === 'string' &&
                ['TimeoutError', 'RequestTimeout', 'SlowDown', 'Throttling'].includes(providerError.name))
        ) {
            return true;
        }

        if (typeof status === 'number') {
            return false;
        }

        current = providerError.cause;
    }

    return false;
}

/**
 * Converts known provider failures for the adapter to throw; unknown errors keep their identity.
 *
 * @param error SDK or transport rejection.
 * @param context Adapter operation that observed the failure.
 * @returns A mapped application exception or the normalized original error.
 */
export function translateStorageError(error: unknown, context: ExceptionContext): Error {
    if (error === null || typeof error !== 'object') {
        return toError(error);
    }

    const providerError = error as StorageProviderError,
        name = typeof providerError.name === 'string' ? providerError.name : '';

    if (['NoSuchBucket', 'CredentialsProviderError'].includes(name)) {
        return new SystemException(`Storage provider configuration failed (${name}).`, {
            cause: providerError,
            context,
        });
    }

    const status = providerError.$metadata?.httpStatusCode;

    if (status === 404 || ['NotFound', 'NoSuchKey', 'NoSuchUpload'].includes(name)) {
        return new ResourceNotFoundException(ResourceNotFoundMessage.DEFAULT, { cause: providerError });
    }

    if (['InvalidPart', 'InvalidPartOrder', 'EntityTooSmall'].includes(name)) {
        return new InvalidInputException(InvalidInputMessage.DEFAULT, { cause: providerError });
    }

    if (status === 409 || status === 412 || ['ConditionalRequestConflict', 'PreconditionFailed'].includes(name)) {
        return new ResourceConflictException(ResourceConflictMessage.DEFAULT, { cause: providerError });
    }

    if (isStorageUnavailable(error)) {
        return new DependencyUnavailableException(DependencyUnavailableMessage.DEFAULT, { cause: providerError });
    }

    if (typeof status === 'number' && status >= 400 && status < 500) {
        return new SystemException(`Storage provider rejected the request (${status}, ${name || 'unknown'}).`, {
            cause: providerError,
            context,
        });
    }

    return toError(providerError);
}
