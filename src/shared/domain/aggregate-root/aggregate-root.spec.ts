/**
 * @file aggregate-root.spec.ts
 * @description Verifies how aggregates accumulate and drain durable jobs.
 */

import { AggregateRoot } from 'src/shared/domain/aggregate-root/aggregate-root';
import type { JobDefinition } from 'src/shared/domain/job';
import { beforeEach, describe, expect, it } from 'vitest';

describe('AggregateRoot', () => {
    /**
     * Exposes job registration through a minimal concrete aggregate.
     */
    class AggregateFixture extends AggregateRoot {
        /**
         * Creates a fresh aggregate with the given identity.
         *
         * @param id Identifier used to scope jobs to this aggregate.
         */
        constructor(id: string) {
            super(id, 0);
        }

        /**
         * Adds jobs through the aggregate's protected contract.
         */
        readonly raiseJobs = this.addJob.bind(this);
    }

    /**
     * Aggregate whose pending jobs are observed by each test.
     */
    let aggregate: AggregateFixture;

    beforeEach(() => {
        aggregate = new AggregateFixture('aggregate-1');
    });

    it('returns and clears all pending jobs without changing the previous result on the next pull', () => {
        const first: JobDefinition = {
                deliveryId: 'delivery-1',
                aggregateId: aggregate.id,
                queueName: 'fixture.first.queue.v1',
                payload: { reason: 'state-changed' },
            },
            second: JobDefinition = {
                deliveryId: 'delivery-2',
                aggregateId: aggregate.id,
                queueName: 'fixture.second.queue.v1',
            },
            later: JobDefinition = { ...second, deliveryId: 'delivery-3' };

        aggregate.raiseJobs([first]);
        aggregate.raiseJobs([second]);

        const pending = aggregate.pullJobs();

        expect(aggregate.pullJobs()).toStrictEqual([]);

        aggregate.raiseJobs([later]);

        expect(aggregate.pullJobs()).toStrictEqual([later]);
        expect(pending).toStrictEqual([first, second]);
    });

    it('keeps pending jobs isolated by aggregate instance', () => {
        const other = new AggregateFixture('aggregate-2'),
            job = { deliveryId: 'delivery-1', aggregateId: aggregate.id, queueName: 'fixture.first.queue.v1' } as const;

        aggregate.raiseJobs([job]);

        expect(other.pullJobs()).toStrictEqual([]);
        expect(aggregate.pullJobs()).toStrictEqual([job]);
    });
});
