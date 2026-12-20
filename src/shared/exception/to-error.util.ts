/**
 * @file to-error.util.ts
 * @description Normalizes thrown values for reporting boundaries that require an Error.
 */

/**
 * Preserves existing errors, extracts non-empty string `message` fields from error-like objects
 * without serializing arbitrary properties, and wraps other values without letting failed string
 * conversion replace the original failure. A wrapper's stack identifies the reporting boundary.
 *
 * @param value The caught value to report
 * @returns The original Error or a wrapper retaining the original value as cause
 */
export function toError(value: unknown): Error {
    if (value instanceof Error) {
        return value;
    }

    if (typeof value === 'object' && value !== null) {
        try {
            const message = (value as { readonly message?: unknown }).message;

            if (typeof message === 'string' && message.trim().length > 0) {
                return new Error(message, { cause: value });
            }
        } catch {
            return new Error('Non-Error value thrown', { cause: value });
        }
    }

    try {
        return new Error(String(value), { cause: value });
    } catch {
        return new Error('Non-Error value thrown', { cause: value });
    }
}
