/**
 * @file soft-deletable-aggregate-root.spec.ts
 * @description Verifies the shared mutation guard for soft-deleted aggregates.
 */

import { SoftDeletableAggregateRoot } from 'src/shared/domain/aggregate-root/soft-deletable-aggregate-root';
import { ExceptionKind } from 'src/shared/exception';
import { describe, expect, it } from 'vitest';

describe('SoftDeletableAggregateRoot', () => {
    /**
     * Exposes the base deletion operations without adding a domain rule.
     */
    class AggregateFixture extends SoftDeletableAggregateRoot {
        /**
         * Loads the aggregate with its persisted deletion state.
         *
         * @param deletedAt Persisted deletion time, or null for an active aggregate.
         */
        constructor(deletedAt: Date | null) {
            super('aggregate-1', 0, deletedAt);
        }

        /**
         * Records a deletion using the base aggregate operation.
         *
         * @param deletedAt Timestamp of the deletion.
         */
        public override setDeletedAt(deletedAt: Date) {
            super.setDeletedAt(deletedAt);
        }

        /**
         * Checks the base invariant before a mutation.
         *
         * @param method Name of the attempted mutation.
         */
        public override assertNotDeleted(method: string) {
            super.assertNotDeleted(method);
        }
    }

    /**
     * Timestamp used for persisted and newly applied deletion.
     */
    const deletedAt = new Date('2026-01-01T00:00:00Z');

    it('allows a mutation to proceed while the aggregate is active', () => {
        const aggregate = new AggregateFixture(null);

        expect(() => aggregate.assertNotDeleted('rename')).not.toThrow();
    });

    it('rejects mutation on an aggregate loaded as deleted and identifies the attempted operation', () => {
        const aggregate = new AggregateFixture(deletedAt);

        expect(() => aggregate.assertNotDeleted('rename')).toThrow(
            expect.objectContaining({
                kind: ExceptionKind.SYSTEM,
                context: { class: AggregateFixture.name, method: 'rename', id: aggregate.id },
            }),
        );
    });

    it('records the deletion timestamp and blocks further mutation', () => {
        const aggregate = new AggregateFixture(null);

        aggregate.setDeletedAt(deletedAt);

        expect(aggregate.deletedAt).toStrictEqual(deletedAt);
        expect(() => aggregate.assertNotDeleted('rename')).toThrow(
            expect.objectContaining({ kind: ExceptionKind.SYSTEM }),
        );
    });
});
