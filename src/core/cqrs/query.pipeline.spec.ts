/**
 * @file query.pipeline.spec.ts
 * @description Verifies ordered query dispatch, short-circuiting, and failure propagation.
 */

import { Query, type IQuery, type QueryBus } from '@nestjs/cqrs';
import { QueryPipeline, type IQueryBehavior } from 'src/core/cqrs/query.pipeline';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

describe('QueryPipeline', () => {
    let /**
         * Ordered behaviors configured for the dispatch.
         */
        behaviors: IQueryBehavior[],
        /**
         * Captures queries that reach the framework bus.
         */
        dispatch: MockInstance<QueryBus['execute']>,
        /**
         * Fresh chain for the query being dispatched.
         */
        pipeline: QueryPipeline;

    beforeEach(() => {
        const bus: Pick<QueryBus, 'execute'> = {
            execute: () => {
                throw new Error('Unexpected query dispatch.');
            },
        };
        behaviors = [];
        dispatch = vi.spyOn(bus, 'execute');

        // The pipeline uses only the dispatch method of the framework bus.
        pipeline = new QueryPipeline(bus as QueryBus, behaviors);
    });

    it('dispatches directly and preserves the handler result when the chain is empty', async () => {
        const query = new Query<string>();
        dispatch.mockResolvedValue('fresh profile');

        await expect(pipeline.execute(query)).resolves.toBe('fresh profile');

        expect(dispatch).toHaveBeenCalledExactlyOnceWith(query);
    });

    it('wraps the handler with behaviors in registration order', async () => {
        const query = new Query<string>(),
            steps: string[] = [];

        behaviors.push(
            {
                async execute<T>(_: IQuery, next: () => Promise<T>): Promise<T> {
                    steps.push('first before');

                    const result = await next();

                    steps.push('first after');

                    return result;
                },
            },
            {
                async execute<T>(_: IQuery, next: () => Promise<T>): Promise<T> {
                    steps.push('second before');

                    const result = await next();

                    steps.push('second after');

                    return result;
                },
            },
        );
        dispatch.mockImplementation(() => {
            steps.push('handler');

            return Promise.resolve('fresh profile');
        });

        await expect(pipeline.execute(query)).resolves.toBe('fresh profile');

        expect(steps).toStrictEqual(['first before', 'second before', 'handler', 'second after', 'first after']);
        expect(dispatch).toHaveBeenCalledExactlyOnceWith(query);
    });

    it('returns a short-circuit result without running later behaviors or the handler', async () => {
        const cache: IQueryBehavior = { execute: (_, next) => next() },
            later: IQueryBehavior = { execute: (_, next) => next() },
            executeLater = vi.spyOn(later, 'execute');

        vi.spyOn(cache, 'execute').mockResolvedValue('cached profile');
        behaviors.push(cache, later);

        await expect(pipeline.execute(new Query<string>())).resolves.toBe('cached profile');

        expect(executeLater).not.toHaveBeenCalled();
        expect(dispatch).not.toHaveBeenCalled();
    });

    it('preserves a handler rejection through the chain', async () => {
        const error = new Error('Query handler failed.');
        behaviors.push({ execute: (_, next) => next() });
        dispatch.mockRejectedValue(error);

        await expect(pipeline.execute(new Query<string>())).rejects.toBe(error);
    });
});
