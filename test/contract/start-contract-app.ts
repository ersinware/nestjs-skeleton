/**
 * @file start-contract-app.ts
 * @description Starts the compiled application for Schemathesis with rate-limit counter admission bypassed.
 */

// Preserve production instrumentation order before loading application dependencies.
import 'reflect-metadata';
import 'src/instrument';
import 'src/tracing';

import { ConfigService } from '@nestjs/config';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from 'src/app.module';
import { configureApplication, createApplicationAdapter } from 'src/core/bootstrap';
import { ENV } from 'src/core/config';
import {
    TOKEN_RATE_LIMIT_COUNTER_PORT,
    type IRateLimitCounterPort,
} from 'src/core/security/rate-limiting/port/rate-limit-counter.port';
import { createTestModule } from 'test/shared/test-module';

/**
 * Keeps fuzz requests reaching application logic while preserving production guards and readiness.
 * The contract startup command resolves application imports to the compiled build.
 */
async function bootstrap() {
    const module = await createTestModule({
            imports: [AppModule],
            providerOverrides: [
                {
                    provide: TOKEN_RATE_LIMIT_COUNTER_PORT,
                    useValue: { consume: () => Promise.resolve({ allowed: true }) } satisfies IRateLimitCounterPort,
                },
            ],
            init: false,
        }),
        app = module.createNestApplication<NestFastifyApplication>(createApplicationAdapter(), {
            bufferLogs: true,
        });

    configureApplication(app);

    await app.listen(app.get(ConfigService).getOrThrow<number>(ENV.PORT), '0.0.0.0');
}

void bootstrap();
