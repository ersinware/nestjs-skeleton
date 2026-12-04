/**
 * @file health.controller.spec.ts
 * @description Verifies how the detailed health endpoint handles health query results and failures.
 */

import type { TestingModule } from '@nestjs/testing';
import { QueryPipeline } from 'src/core/cqrs';
import {
    GetHealthStatusQuery,
    type GetHealthStatusResult,
} from 'src/module/health/application/query/get-health-status/query';
import { HealthController } from 'src/module/health/presentation/controller/health.controller';
import { ResponseHealthyDto } from 'src/module/health/presentation/dto/response-healthy.dto';
import { createTestModule } from 'test/shared/test-module';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('HealthController', () => {
    let /**
         * Hosts the controller and query pipeline mock for the current test.
         */
        module: TestingModule,
        /**
         * Replaces the query pipeline so tests can control and inspect health query execution.
         */
        execute: Mock<(query: GetHealthStatusQuery) => Promise<GetHealthStatusResult>>;

    beforeEach(async () => {
        execute = vi.fn<(query: GetHealthStatusQuery) => Promise<GetHealthStatusResult>>();

        module = await createTestModule({
            controllers: [HealthController],
            providers: [
                {
                    provide: QueryPipeline,
                    useValue: { execute },
                },
            ],
            init: false,
        });
    });

    afterEach(async () => {
        await module?.close();
    });

    it('converts the healthy query result into a response DTO with the storage indicator', async () => {
        const indicators = {
                memory_heap: { status: 'up' },
                memory_rss: { status: 'up' },
                database: { status: 'up' },
                database_replica: { status: 'up' },
                session: { status: 'up' },
                rate_limit: { status: 'up' },
                cache: { status: 'up' },
                storage: { status: 'up' },
            } as const,
            result = { status: 'ok', info: indicators, error: {}, details: indicators } as const;

        execute.mockResolvedValueOnce(result);

        const response = await module.get(HealthController).getStatus();

        expect(response).toBeInstanceOf(ResponseHealthyDto);
        expect(response).toEqual(result);
        expect(execute).toHaveBeenCalledExactlyOnceWith(new GetHealthStatusQuery());
    });

    it('preserves a query failure for the HTTP exception filter', async () => {
        const error = new Error('Health query failed.');
        execute.mockRejectedValueOnce(error);

        await expect(module.get(HealthController).getStatus()).rejects.toBe(error);
    });
});
