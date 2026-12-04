/**
 * @file global-exception.filter.fixture.ts
 * @description Raises scenario-specific failures through the production HTTP pipeline.
 */

import { Controller, Get } from '@nestjs/common';
import { HttpCache, HttpCachePolicy } from 'src/core/http';
import { Public } from 'src/core/security/auth';
import { RateLimit, RateLimitPolicy } from 'src/core/security/rate-limiting';

/**
 * Exposes framework failures that production endpoints cannot reliably trigger on demand.
 */
@Public()
@Controller('health-exception-trigger')
export class ExceptionTriggerController {
    /**
     * Supplies the failure from inside the request context, where refusal evidence can be written.
     */
    fail: () => Promise<never> = () => Promise.reject(new Error('No scenario failure was configured.'));

    /**
     * Exercises the global filter through a route whose name resembles a health probe.
     *
     * @returns The rejected scenario operation.
     */
    @Get()
    @RateLimit(RateLimitPolicy.DEFAULT)
    @HttpCache(HttpCachePolicy.NO_STORE)
    triggerFailure(): Promise<never> {
        return this.fail();
    }
}
