/**
 * @file app.exception.spec.ts
 * @description Verifies AppException metadata attachment and structural taxonomy predicates.
 */

import { defineAuditAction } from 'src/shared/domain/audit';
import {
    AppException,
    isAppException,
    isExceptionOfKind,
    isExceptionWithAudit,
} from 'src/shared/exception/app.exception';
import { ExceptionKind } from 'src/shared/exception/exception-kind.enum';
import { SystemException } from 'src/shared/exception/system.exception';
import { TerminalJobException } from 'src/shared/exception/terminal-job.exception';
import { describe, expect, it } from 'vitest';

describe('AppException', () => {
    /**
     * Minimal concrete subclass used to exercise base AppException construction.
     */
    class ExampleAppException extends AppException {
        override readonly kind = ExceptionKind.INVALID_INPUT;
    }

    it('names the exception after the concrete subclass and omits absent metadata', () => {
        const exception = new ExampleAppException('Input is invalid.');

        expect(exception).toBeInstanceOf(Error);
        expect(exception.name).toBe(ExampleAppException.name);
        expect(exception.message).toBe('Input is invalid.');
        expect(exception.kind).toBe(ExceptionKind.INVALID_INPUT);
        expect(exception.cause).toBeUndefined();
        expect(exception.context).toBeUndefined();
        expect(exception.audit).toBeUndefined();
    });

    it('preserves cause, diagnostic context, and refusal audit metadata when provided', () => {
        const cause = new Error('Underlying failure.'),
            context = { class: 'ExampleHandler', method: 'execute', attempt: 2 } as const,
            audit = { action: defineAuditAction('MODULE_UPDATE_FAILED'), reason: 'ACCOUNT_BANNED' } as const,
            exception = new ExampleAppException('Operation refused.', {
                cause,
                context,
                audit,
            });

        expect(exception.cause).toBe(cause);
        expect(exception.context).toStrictEqual(context);
        expect(exception.audit).toStrictEqual(audit);
    });

    it('preserves cause without attaching context or audit when only cause is supplied', () => {
        const cause = new Error('Underlying failure.'),
            exception = new ExampleAppException('Operation refused.', { cause });

        expect(exception.cause).toBe(cause);
        expect(exception.context).toBeUndefined();
        expect(exception.audit).toBeUndefined();
    });

    describe('diagnostic exceptions', () => {
        it.each([
            { Exception: SystemException, kind: ExceptionKind.SYSTEM },
            { Exception: TerminalJobException, kind: ExceptionKind.TERMINAL_JOB },
        ])('retains diagnostic context and cause without refusal audit for $Exception.name', ({ Exception, kind }) => {
            const cause = new Error('Underlying driver fault.'),
                context = { class: 'ExampleConsumer', method: 'consume', deliveryId: 'del-1' } as const,
                error = new Exception('Internal processing fault.', { cause, context });

            expect(error).toBeInstanceOf(Error);
            expect(error.name).toBe(Exception.name);
            expect(error.kind).toBe(kind);
            expect(error.message).toBe('Internal processing fault.');
            expect(error.context).toStrictEqual(context);
            expect(error.cause).toBe(cause);
            expect(error.audit).toBeUndefined();
        });
    });

    describe('isAppException', () => {
        it('accepts an AppException subclass instance', () => {
            expect(isAppException(new ExampleAppException('Input is invalid.'))).toBe(true);
        });

        it.each(Object.values(ExceptionKind))('accepts a structurally equivalent object with kind %s', (kind) => {
            expect(isAppException({ kind, message: 'Failure.' })).toBe(true);
        });

        it.each<readonly [string, unknown]>([
            ['null', null],
            ['undefined', undefined],
            ['a string', 'Failure.'],
            ['a number', 500],
            ['a native Error', new Error('Failure.')],
            ['an object with an unknown kind', { kind: 'UNKNOWN', message: 'Failure.' }],
            ['an object without kind', { message: 'Failure.' }],
            ['an object without message', { kind: ExceptionKind.INVALID_INPUT }],
            ['an object with a non-string message', { kind: ExceptionKind.INVALID_INPUT, message: 42 }],
        ])('rejects %s', (_, candidate) => {
            expect(isAppException(candidate)).toBe(false);
        });
    });

    describe('isExceptionOfKind', () => {
        it('matches an AppException instance of the requested kind', () => {
            expect(isExceptionOfKind(new ExampleAppException('Input is invalid.'), ExceptionKind.INVALID_INPUT)).toBe(
                true,
            );
        });

        it('matches a structurally equivalent object of the requested kind without requiring a message', () => {
            expect(
                isExceptionOfKind({ kind: ExceptionKind.RESOURCE_NOT_FOUND }, ExceptionKind.RESOURCE_NOT_FOUND),
            ).toBe(true);
        });

        it('rejects an AppException instance of a different kind', () => {
            expect(
                isExceptionOfKind(new ExampleAppException('Input is invalid.'), ExceptionKind.RESOURCE_NOT_FOUND),
            ).toBe(false);
        });

        it.each<readonly [string, unknown]>([
            ['null', null],
            ['undefined', undefined],
            ['a primitive matching the kind value', ExceptionKind.INVALID_INPUT],
            ['a native Error', new Error('Failure.')],
            ['an object with a different kind', { kind: ExceptionKind.SYSTEM }],
            ['an object with an unknown kind', { kind: 'UNKNOWN' }],
            ['an object without kind', {}],
        ])('rejects %s', (_, candidate) => {
            expect(isExceptionOfKind(candidate, ExceptionKind.INVALID_INPUT)).toBe(false);
        });
    });

    describe('isExceptionWithAudit', () => {
        it('accepts an AppException carrying module-owned refusal audit metadata', () => {
            expect(
                isExceptionWithAudit(
                    new ExampleAppException('Denied.', {
                        audit: { action: defineAuditAction('MODULE_UPDATE_FAILED'), reason: 'ACCOUNT_BANNED' },
                    }),
                ),
            ).toBe(true);
        });

        it('accepts a structurally equivalent object with a recognized kind and complete audit metadata', () => {
            expect(
                isExceptionWithAudit({
                    kind: ExceptionKind.ACCESS_DENIED,
                    audit: { action: 'CUSTOM_REFUSAL', reason: 'ACCOUNT_BANNED' },
                }),
            ).toBe(true);
        });

        it.each<readonly [string, unknown]>([
            ['null', null],
            ['undefined', undefined],
            ['a primitive', 'Denied.'],
            ['an AppException without audit metadata', new ExampleAppException('Denied.')],
            ['an object with null audit metadata', { kind: ExceptionKind.ACCESS_DENIED, audit: null }],
            ['an object with non-object audit metadata', { kind: ExceptionKind.ACCESS_DENIED, audit: 'REFUSED' }],
            [
                'an object with an unknown kind',
                { kind: 'UNKNOWN', audit: { action: 'REFUSED', reason: 'ACCOUNT_BANNED' } },
            ],
            [
                'an object with an empty audit action',
                { kind: ExceptionKind.ACCESS_DENIED, audit: { action: '', reason: 'ACCOUNT_BANNED' } },
            ],
            [
                'an object with a non-string audit action',
                { kind: ExceptionKind.ACCESS_DENIED, audit: { action: 123, reason: 'ACCOUNT_BANNED' } },
            ],
            ['an object without an audit reason', { kind: ExceptionKind.ACCESS_DENIED, audit: { action: 'REFUSED' } }],
            [
                'an object with a non-string audit reason',
                { kind: ExceptionKind.ACCESS_DENIED, audit: { action: 'REFUSED', reason: null } },
            ],
        ])('rejects %s', (_, candidate) => {
            expect(isExceptionWithAudit(candidate)).toBe(false);
        });
    });
});
