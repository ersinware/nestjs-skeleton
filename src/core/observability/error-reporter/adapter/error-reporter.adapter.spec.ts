/**
 * @file error-reporter.adapter.spec.ts
 * @description Verifies structured error logging and preservation of the original tracked failure.
 */

import { ErrorReporterAdapter } from 'src/core/observability/error-reporter/adapter/error-reporter.adapter';
import type { IExceptionTrackerPort } from 'src/core/observability/exception-tracker';
import type { ILoggerPort } from 'src/core/observability/logger';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('ErrorReporterAdapter', () => {
    /**
     * Identifies the handling boundary that reports each failure.
     */
    const reportContext = { class: 'JobConsumer', method: 'handle' } as const;

    let /**
         * Captures the structured log for a reported failure.
         */
        logError: Mock<ILoggerPort['error']>,
        /**
         * Captures the original failure sent to exception tracking.
         */
        captureException: Mock<IExceptionTrackerPort['captureException']>,
        /**
         * Reporter instance created for each test.
         */
        reporter: ErrorReporterAdapter;

    beforeEach(() => {
        logError = vi.fn<ILoggerPort['error']>();
        captureException = vi.fn<IExceptionTrackerPort['captureException']>();
        reporter = new ErrorReporterAdapter(
            {
                info: vi.fn<ILoggerPort['info']>(),
                warn: vi.fn<ILoggerPort['warn']>(),
                error: logError,
            },
            { captureException },
        );
    });

    it('logs the supplied message and data while preserving the original Error for both destinations', () => {
        const error = new Error('Write failed.'),
            message = 'Job processing failed.',
            data = { queue: 'email' } as const;

        reporter.report(error, { ...reportContext, message, data });

        expect(logError.mock.calls).toStrictEqual([[{ ...reportContext, message, data, error }]]);
        expect(logError.mock.calls[0]?.[0].error).toBe(error);
        expect(captureException).toHaveBeenCalledTimes(1);
        expect(captureException.mock.calls[0]?.[0]).toBe(error);
    });

    it.each([{}, { message: '' }])('uses the error message and omits absent log data for context %j', (overrides) => {
        const error = new Error('Write failed.');

        reporter.report(error, { ...reportContext, ...overrides });

        expect(logError.mock.calls).toStrictEqual([[{ ...reportContext, message: error.message, error }]]);
    });

    it.each<{ readonly thrownValue: unknown; readonly message: string }>([
        { thrownValue: { message: 'Worker failed.', detail: 'private' }, message: 'Worker failed.' },
        { thrownValue: 'Job failed.', message: 'Job failed.' },
        {
            thrownValue: {
                toString: (): never => {
                    throw new Error('Cannot convert to string.');
                },
            },
            message: 'Non-Error value thrown',
        },
    ])('normalizes a non-Error value for logging as "$message" and tracks the original', ({ thrownValue, message }) => {
        reporter.report(thrownValue, reportContext);

        const log = logError.mock.calls[0]?.[0];

        expect(logError).toHaveBeenCalledTimes(1);
        expect(log).toMatchObject({ ...reportContext, message });
        expect(log?.error).toBeInstanceOf(Error);
        expect(log?.error).toMatchObject({ message, cause: thrownValue });
        expect(captureException).toHaveBeenCalledTimes(1);
        expect(captureException.mock.calls[0]?.[0]).toBe(thrownValue);
    });
});
