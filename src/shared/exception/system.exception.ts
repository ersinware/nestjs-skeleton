/**
 * @file system.exception.ts
 * @description Exception signalling an unexpected internal system failure, together with its client-safe message vocabulary.
 */

import { AppException, type DiagnosticExceptionOptions } from 'src/shared/exception/app.exception';
import { ExceptionKind } from 'src/shared/exception/exception-kind.enum';

/**
 * Enum defining the client-safe messages of internal system failures.
 */
export enum SystemMessage {
    /**
     * Default internal failure message, deliberately generic so no internal detail leaks to clients.
     */
    DEFAULT = 'An unexpected internal error occurred.',
}

/**
 * Signals an unexpected internal failure with no more specific category.
 */
export class SystemException extends AppException {
    override readonly kind = ExceptionKind.SYSTEM;

    /**
     * Creates the exception.
     *
     * @param message The diagnostic description of the failure, for the log and Sentry; the client always receives {@link SystemMessage.DEFAULT}
     * @param options The required forensic origin context and optional underlying cause
     */
    constructor(message: string, options: DiagnosticExceptionOptions) {
        super(message, options);
    }
}
