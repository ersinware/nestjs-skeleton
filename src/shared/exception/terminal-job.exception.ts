/**
 * @file terminal-job.exception.ts
 * @description Defines job failures that require intervention instead of automatic retries.
 */

import { AppException, type DiagnosticExceptionOptions } from 'src/shared/exception/app.exception';
import { ExceptionKind } from 'src/shared/exception/exception-kind.enum';

/**
 * Signals an unrecoverable job failure for the queue boundary to settle terminally.
 */
export class TerminalJobException extends AppException {
    override readonly kind = ExceptionKind.TERMINAL_JOB;

    /**
     * Creates an actionable failure while retaining its forensic origin and optional cause.
     *
     * @param message Diagnostic description masked at HTTP boundaries
     * @param options Required forensic origin context and optional underlying cause
     */
    constructor(message: string, options: DiagnosticExceptionOptions) {
        super(message, options);
    }
}
