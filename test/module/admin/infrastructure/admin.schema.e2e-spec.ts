/**
 * @file admin.schema.e2e-spec.ts
 * @description Verifies the root-account uniqueness guarantee in the applied PostgreSQL schema.
 */

import type { TestingModule } from '@nestjs/testing';
import { asc, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DatabaseModule, isUniqueViolation, TOKEN_DATABASE_CLIENT } from 'src/core/database';
import { admin } from 'src/module/admin/infrastructure/admin.schema';
import { Permission } from 'src/shared/domain/principal';
import { TestCleaner } from 'test/shared/cleanup/test.cleaner';
import { createTestConfigModule, createTestModule } from 'test/shared/test-module';
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

describe('Admin root account uniqueness', () => {
    TestCleaner.registerForSuite();

    /**
     * Owns the production database providers used by the current scenario.
     */
    let module: TestingModule;

    beforeEach(async () => {
        module = await createTestModule({ imports: [createTestConfigModule(), DatabaseModule], init: false });
    });

    afterEach(async () => {
        await module?.close();
    });

    it('rejects a second root on insert or promotion and preserves ordinary accounts', async () => {
        const database = module.get<NodePgDatabase>(TOKEN_DATABASE_CLIENT),
            rootId = uuidv7(),
            adminId = uuidv7(),
            rejectedId = uuidv7(),
            rootPermissions = [Permission.ADMIN_ROOT] as const;

        await database.insert(admin).values([
            { id: rootId, name: 'Root Admin', email: 'root@example.test', permissions: rootPermissions },
            { id: adminId, name: 'Ordinary Admin', email: 'ordinary@example.test' },
        ]);

        await expect(
            database.insert(admin).values({
                id: rejectedId,
                name: 'Second Root',
                email: 'second-root@example.test',
                permissions: rootPermissions,
            }),
        ).rejects.toSatisfy((error: unknown) => isUniqueViolation(error, 'admin_root_unique_idx'));
        await expect(
            database.update(admin).set({ permissions: rootPermissions }).where(eq(admin.id, adminId)),
        ).rejects.toSatisfy((error: unknown) => isUniqueViolation(error, 'admin_root_unique_idx'));
        expect(
            await database.select({ id: admin.id, permissions: admin.permissions }).from(admin).orderBy(asc(admin.id)),
        ).toStrictEqual([
            { id: rootId, permissions: rootPermissions },
            { id: adminId, permissions: [] },
        ]);
    });
});
