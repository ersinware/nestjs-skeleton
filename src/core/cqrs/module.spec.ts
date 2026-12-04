/**
 * @file module.spec.ts
 * @description Verifies the behavior order registered by the CQRS pipeline module.
 */

import { Module } from '@nestjs/common';
import { Command, CommandHandler, Query, QueryHandler, type ICommandHandler, type IQueryHandler } from '@nestjs/cqrs';
import type { TestingModule } from '@nestjs/testing';
import { context, trace, type SpanContext } from '@opentelemetry/api';
import { node, tracing } from '@opentelemetry/sdk-node';
import { CacheModule, TOKEN_CACHE_PORT, type ICachePort } from 'src/core/cache';
import type { ICacheInvalidatingCommand } from 'src/core/cqrs/cache-invalidation.behavior';
import { CommandPipeline } from 'src/core/cqrs/command.pipeline';
import { CqrsPipelineModule } from 'src/core/cqrs/module';
import type { ICacheableQuery } from 'src/core/cqrs/query-caching.behavior';
import { QueryPipeline } from 'src/core/cqrs/query.pipeline';
import {
    ErrorReporterModule,
    TOKEN_ERROR_REPORTER_PORT,
    type IErrorReporterPort,
} from 'src/core/observability/error-reporter';
import { createTestModule } from 'test/shared/test-module';
import {
    afterAll,
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    vi,
    type Mock,
    type MockInstance,
} from 'vitest';

describe('CqrsPipelineModule', () => {
    /**
     * Provides a cache port without creating a Redis connection.
     */
    @Module({})
    class CacheFixtureModule {}

    /**
     * Provides an error reporter without starting logging or exception tracking.
     */
    @Module({})
    class ErrorReporterFixtureModule {}

    /**
     * A dispatched read that can be served from cache.
     */
    class ProfileQuery extends Query<string> implements ICacheableQuery {
        /**
         * Keeps the cached profile available for one minute.
         */
        readonly cacheTtlSeconds = 60;

        /**
         * Identifies the cached query result.
         *
         * @returns The profile cache key.
         */
        cacheKey(): string {
            return 'profile:42';
        }
    }

    /**
     * Supplies a distinct result when the query reaches the Nest handler.
     */
    @QueryHandler(ProfileQuery)
    class ProfileQueryHandler implements IQueryHandler<ProfileQuery> {
        /**
         * Returns the uncached profile.
         *
         * @returns The fresh result.
         */
        execute(): Promise<string> {
            return Promise.resolve('fresh profile');
        }
    }

    /**
     * A dispatched mutation with an immediate cache eviction.
     */
    class UpdateProfileCommand extends Command<string> implements ICacheInvalidatingCommand {
        /**
         * Identifies the cache entry dirtied by the mutation.
         *
         * @returns The profile cache key to evict.
         */
        invalidatedKeys(): readonly string[] {
            return ['profile:73'];
        }
    }

    /**
     * Provides a successful result through the real command bus.
     */
    @CommandHandler(UpdateProfileCommand)
    class UpdateProfileHandler implements ICommandHandler<UpdateProfileCommand> {
        /**
         * Completes the mutation without side effects outside the test.
         *
         * @returns The successful mutation result.
         */
        execute(): Promise<string> {
            return Promise.resolve('updated profile');
        }
    }

    const /**
         * Observes completed spans without exporting telemetry externally.
         */
        exporter = new tracing.InMemorySpanExporter(),
        /**
         * Makes active CQRS spans visible to the in-process cache substitute.
         */
        tracerProvider = new node.NodeTracerProvider({
            sampler: new tracing.AlwaysOnSampler(),
            spanProcessors: [new tracing.SimpleSpanProcessor(exporter)],
        });

    let /**
         * Observes eviction at the cache boundary.
         */
        evict: Mock<ICachePort['delete']>,
        /**
         * Returns the controlled cache lookup result.
         */
        get: MockInstance<ICachePort['get']>,
        /**
         * Owns the current scenario's Nest providers.
         */
        module: TestingModule;

    beforeAll(() => {
        tracerProvider.register({ propagator: null });
    });

    afterAll(async () => {
        trace.disable();
        context.disable();
        await tracerProvider.shutdown();
    });

    beforeEach(async () => {
        evict = vi.fn<ICachePort['delete']>().mockResolvedValue(undefined);

        const cachePort: ICachePort = {
            get: () => Promise.resolve(null),
            set: () => Promise.resolve(),
            delete: evict,
        };

        module = await createTestModule({
            imports: [CqrsPipelineModule],
            providers: [ProfileQueryHandler, UpdateProfileHandler],
            moduleOverrides: [
                {
                    module: CacheModule,
                    useModule: {
                        module: CacheFixtureModule,
                        providers: [{ provide: TOKEN_CACHE_PORT, useValue: cachePort }],
                        exports: [TOKEN_CACHE_PORT],
                    },
                },
                {
                    module: ErrorReporterModule,
                    useModule: {
                        module: ErrorReporterFixtureModule,
                        providers: [
                            {
                                provide: TOKEN_ERROR_REPORTER_PORT,
                                useValue: {
                                    report: vi.fn<IErrorReporterPort['report']>(),
                                } satisfies IErrorReporterPort,
                            },
                        ],
                        exports: [TOKEN_ERROR_REPORTER_PORT],
                    },
                },
            ],
            init: false,
        });
        get = vi.spyOn(cachePort, 'get');
        await module.init();
    });

    afterEach(async () => {
        await module?.close();
    });

    it('finishes a query span on a cache hit without executing the handler', async () => {
        const execute = vi.spyOn(module.get(ProfileQueryHandler), 'execute');

        get.mockResolvedValueOnce('cached profile');

        await expect(module.get(QueryPipeline).execute(new ProfileQuery())).resolves.toBe('cached profile');
        expect(execute).not.toHaveBeenCalled();
        expect(exporter.getFinishedSpans().map((span) => span.name)).toContain('query ProfileQuery');
    });

    it('evicts the cache entry while the command span is recording', async () => {
        let evictionContext: SpanContext | undefined;

        evict.mockImplementationOnce(() => {
            const span = trace.getActiveSpan();
            if (span?.isRecording()) {
                evictionContext = span.spanContext();
            }

            return Promise.resolve();
        });

        await expect(module.get(CommandPipeline).execute(new UpdateProfileCommand())).resolves.toBe('updated profile');
        expect(evict).toHaveBeenCalledExactlyOnceWith('profile:73');
        expect(evictionContext).toBeDefined();
        expect(evictionContext).toStrictEqual(
            exporter
                .getFinishedSpans()
                .find((span) => span.name === 'command UpdateProfileCommand')
                ?.spanContext(),
        );
    });
});
