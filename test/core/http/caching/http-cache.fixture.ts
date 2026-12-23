/**
 * @file http-cache.fixture.ts
 * @description Exposes public cache-policy routes through the production HTTP pipeline.
 */

import { Controller, Get, HttpCode, HttpStatus } from '@nestjs/common';
import { HttpCache, HttpCachePolicy } from 'src/core/http';
import { Public } from 'src/core/security/auth';
import { RateLimit, RateLimitPolicy } from 'src/core/security/rate-limiting';

/**
 * Provides test-only public GET routes for `PUBLIC_FRESH` and `PUBLIC_REVALIDATE` policies
 * because the skeleton does not yet expose identity-free public production reads.
 */
@Public()
@Controller('http-cache-fixture')
export class HttpCacheFixtureController {
    /**
     * Returns an identity-free payload cached by browsers and shared caches for 60 seconds.
     *
     * @returns Fixed status object.
     */
    @Get('public-fresh')
    @HttpCode(HttpStatus.OK)
    @RateLimit(RateLimitPolicy.DEFAULT)
    @HttpCache(HttpCachePolicy.PUBLIC_FRESH, 60)
    getPublicFresh(): { readonly status: string } {
        return { status: 'fresh' };
    }

    /**
     * Returns an identity-free payload storable by shared caches with mandatory revalidation.
     *
     * @returns Fixed status object.
     */
    @Get('public-revalidate')
    @HttpCode(HttpStatus.OK)
    @RateLimit(RateLimitPolicy.DEFAULT)
    @HttpCache(HttpCachePolicy.PUBLIC_REVALIDATE)
    getPublicRevalidate(): { readonly status: string } {
        return { status: 'revalidate' };
    }
}
