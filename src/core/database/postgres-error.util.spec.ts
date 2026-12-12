/**
 * @file postgres-error.util.spec.ts
 * @description Verifies classification of unique violations and database connection failures.
 */

import { DatabaseError } from 'pg';
import { isUniqueViolation, translateDatabaseFailure } from 'src/core/database/postgres-error.util';
import { DependencyUnavailableException, DependencyUnavailableMessage, ExceptionKind } from 'src/shared/exception';
import { describe, expect, it } from 'vitest';

describe('isUniqueViolation', () => {
    it('returns true when the PostgreSQL unique violation has no constraint name', () => {
        expect(
            isUniqueViolation(Object.assign(new DatabaseError('Duplicate key', 0, 'error'), { code: '23505' })),
        ).toBe(true);
    });

    it('returns the constraint name through multiple wrappers', () => {
        const constraint = 'profile_email_unique';

        expect(
            isUniqueViolation(
                new Error('Write failed', {
                    cause: new Error('Query failed', {
                        cause: Object.assign(new DatabaseError('Duplicate key', 0, 'error'), {
                            code: '23505',
                            constraint,
                        }),
                    }),
                }),
            ),
        ).toBe(constraint);
    });

    it('returns false for a non-unique PostgreSQL violation with a constraint name', () => {
        expect(
            isUniqueViolation(
                Object.assign(new DatabaseError('Check violation', 0, 'error'), {
                    code: '23514',
                    constraint: 'profile_email_check',
                }),
            ),
        ).toBe(false);
    });

    it('rejects an ordinary error carrying the same code', () => {
        expect(isUniqueViolation(Object.assign(new Error('Unexpected write error'), { code: '23505' }))).toBe(false);
    });

    it.each([null, undefined, '23505', { code: '23505', constraint: 'profile_email_unique' }])(
        'returns false for non-Error value %j',
        (value) => {
            expect(isUniqueViolation(value)).toBe(false);
        },
    );
});

describe('translateDatabaseFailure', () => {
    it.each(['ECONNRESET', '08006', '57P01', '53300'])(
        'translates a wrapped connection failure with code %s',
        (code) => {
            const error = new Error('Query failed', {
                cause: Object.assign(new Error('Connection failed'), { code }),
            });

            expect(translateDatabaseFailure(error)).toMatchObject({
                kind: ExceptionKind.DEPENDENCY_UNAVAILABLE,
                message: DependencyUnavailableMessage.DEFAULT,
                cause: error,
            });
        },
    );

    it.each([
        'timeout exceeded when trying to connect',
        'timeout expired',
        'Connection terminated',
        'Connection terminated unexpectedly',
        'Connection terminated due to connection timeout',
        'Client has encountered a connection error and is not queryable',
    ])('translates a driver failure recognized by its message (%s)', (message) => {
        const error = new Error(message);

        expect(translateDatabaseFailure(error)).toMatchObject({
            kind: ExceptionKind.DEPENDENCY_UNAVAILABLE,
            cause: error,
        });
    });

    it.each([
        { code: '23505', message: 'Duplicate key' },
        { code: '08008', message: 'Unknown connection exception' },
        { code: '08P01', message: 'Protocol violation' },
        { code: '28P01', message: 'Password authentication failed' },
        { code: '57014', message: 'Statement canceled' },
    ])('preserves failures outside the connection allowlist ($code)', ({ code, message }) => {
        const error = Object.assign(new DatabaseError(message, 0, 'error'), { code });

        expect(translateDatabaseFailure(error)).toBe(error);
    });

    it.each(['Query read timeout', 'Client was closed and is not queryable', 'Unexpected query error'])(
        'preserves unrecognized driver messages (%s)',
        (message) => {
            const error = new Error(message);

            expect(translateDatabaseFailure(error)).toBe(error);
        },
    );

    it('preserves an existing dependency-unavailable exception with its original cause', () => {
        const error = new DependencyUnavailableException(DependencyUnavailableMessage.DEFAULT, {
            cause: new Error('Connection terminated'),
        });

        expect(translateDatabaseFailure(error)).toBe(error);
    });

    it('preserves non-Error thrown values', () => {
        expect(translateDatabaseFailure('Connection terminated')).toBe('Connection terminated');
    });
});
