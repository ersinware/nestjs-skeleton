/**
 * @file audit.adapter.e2e-spec.ts
 * @description Verifies transaction ownership and durability of audit evidence in PostgreSQL.
 */

import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { ENV, validateConfig } from 'src/core/config';
import { createDatabasePool, DatabaseModule, TOKEN_TRANSACTION_PORT, type ITransactionPort } from 'src/core/database';
import { audit, AuditModule, TOKEN_AUDIT_PORT, type IAuditPort } from 'src/core/observability/audit';
import { isExceptionAudited, runWithAuditContext } from 'src/core/observability/audit/audit-context';
import { defineAuditAction } from 'src/shared/domain/audit';
import { AccessDeniedException } from 'src/shared/exception';
import { TestCleaner } from 'test/shared/cleanup/test.cleaner';
import { uuidv7 } from 'uuidv7';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

describe('Audit evidence in PostgreSQL', () => {
    TestCleaner.registerForSuite();

    let /**
         * Production audit and database providers owned by the current scenario.
         */
        module: TestingModule,
        /**
         * Pool independent of the connection participating in the mutation.
         */
        observerPool: Pool,
        /**
         * Drizzle client used to inspect committed evidence.
         */
        observer: NodePgDatabase;

    /**
     * Reads the committed actions for a scenario-owned subject.
     *
     * @param targetId The subject assigned to the scenario.
     * @returns The actions visible on the independent connection.
     */
    async function readCommittedActions(targetId: string): Promise<readonly string[]> {
        const rows = await observer.select({ action: audit.action }).from(audit).where(eq(audit.targetId, targetId));

        return rows.map(({ action }) => action);
    }

    beforeAll(() => {
        const config = new ConfigService(validateConfig(process.env));

        observerPool = createDatabasePool(config, config.getOrThrow<string>(ENV.DATABASE_URL), 1);
        observer = drizzle(observerPool);
    });

    beforeEach(async () => {
        module = await Test.createTestingModule({
            imports: [
                ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, validate: validateConfig }),
                DatabaseModule,
                AuditModule,
            ],
        }).compile();
        await module.init();
    });

    afterEach(async () => {
        await module?.close();
    });

    afterAll(async () => {
        await observerPool?.end();
    });

    it('makes mutation evidence visible only after the owning transaction commits', async () => {
        const transaction = module.get<ITransactionPort>(TOKEN_TRANSACTION_PORT),
            auditPort = module.get<IAuditPort>(TOKEN_AUDIT_PORT),
            targetId = uuidv7(),
            action = defineAuditAction('AUDIT_TEST_MUTATION_APPLIED');

        await transaction.start(async () => {
            await auditPort.record({ action, targetId });

            expect(await readCommittedActions(targetId)).toStrictEqual([]);
        });

        expect(await readCommittedActions(targetId)).toStrictEqual([action]);
    });

    it('rolls back mutation evidence and preserves independently committed refusal evidence', async () => {
        const transaction = module.get<ITransactionPort>(TOKEN_TRANSACTION_PORT),
            auditPort = module.get<IAuditPort>(TOKEN_AUDIT_PORT),
            targetId = uuidv7(),
            successAction = defineAuditAction('AUDIT_TEST_MUTATION_APPLIED'),
            refusalAction = defineAuditAction('AUDIT_TEST_MUTATION_REFUSED'),
            refusal = new AccessDeniedException();

        await runWithAuditContext({ method: 'PATCH', route: '/fixture/:id', remoteAddress: '192.0.2.10' }, async () => {
            await expect(
                transaction.start(async () => {
                    await auditPort.record({ action: successAction, targetId });
                    await auditPort.record({ action: refusalAction, targetId }, { markExceptionAsAudited: refusal });

                    expect(await readCommittedActions(targetId)).toStrictEqual([refusalAction]);
                    expect(isExceptionAudited(refusal)).toBe(true);

                    throw refusal;
                }),
            ).rejects.toBe(refusal);

            expect(await readCommittedActions(targetId)).toStrictEqual([refusalAction]);
        });
    });
});
