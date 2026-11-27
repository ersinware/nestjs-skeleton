/**
 * @file handler.spec.ts
 * @description Verifies the audit trail record lookup result and failure semantics.
 */

import { GetAuditTrailRecordByIdQueryHandler } from 'src/module/audit-trail/application/query/get-audit-trail-record-by-id/handler';
import type { IGetAuditTrailRecordByIdPort } from 'src/module/audit-trail/application/query/get-audit-trail-record-by-id/port';
import {
    GetAuditTrailRecordByIdQuery,
    type GetAuditTrailRecordByIdResult,
} from 'src/module/audit-trail/application/query/get-audit-trail-record-by-id/query';
import { AuditTrailAuditAction } from 'src/module/audit-trail/shared/audit-trail-audit';
import { PrincipalType } from 'src/shared/domain/principal';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('GetAuditTrailRecordByIdQueryHandler', () => {
    let /**
         * Provides the record or failure from the audit trail reader.
         */
        getById: Mock<IGetAuditTrailRecordByIdPort['getById']>,
        /**
         * Looks up one audit trail record.
         */
        handler: GetAuditTrailRecordByIdQueryHandler;

    beforeEach(() => {
        getById = vi.fn<IGetAuditTrailRecordByIdPort['getById']>();
        handler = new GetAuditTrailRecordByIdQueryHandler({ getById });
    });

    it('returns the full audit trail record for the requested ID', async () => {
        const record: GetAuditTrailRecordByIdResult = {
            id: 'audit-record-id',
            action: AuditTrailAuditAction.AUDIT_TRAIL_ACCESSED,
            reason: null,
            detail: null,
            targetId: null,
            actorId: 'operator-id',
            actorType: PrincipalType.ADMIN,
            remoteAddress: '192.0.2.1',
            route: '/audit-trail',
            method: 'GET',
            userAgent: null,
            traceId: null,
            occurredAt: new Date('2026-01-01T00:00:00Z'),
        };
        getById.mockResolvedValue(record);

        await expect(handler.execute(new GetAuditTrailRecordByIdQuery(record.id))).resolves.toStrictEqual(record);
        expect(getById).toHaveBeenCalledExactlyOnceWith(record.id);
    });

    it('reports a not-found failure when the requested record is absent', async () => {
        getById.mockResolvedValue(null);

        await expect(handler.execute(new GetAuditTrailRecordByIdQuery('audit-record-id'))).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_NOT_FOUND,
        });
    });

    it('preserves the reader unavailability error', async () => {
        const error = new DependencyUnavailableException();
        getById.mockRejectedValue(error);

        await expect(handler.execute(new GetAuditTrailRecordByIdQuery('audit-record-id'))).rejects.toBe(error);
    });
});
