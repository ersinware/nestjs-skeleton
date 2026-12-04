/**
 * @file admin-controller.fixture.ts
 * @description Seeds admin accounts for the Admin HTTP tests.
 */

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import assert from 'node:assert/strict';
import { admin } from 'src/module/admin/infrastructure/admin.schema';
import { uuidv7 } from 'uuidv7';

/**
 * Inserts a scenario-owned admin with the state needed by the request.
 *
 * @param database The current scenario's database client.
 * @param overrides Persisted fields needed for this scenario.
 * @returns The committed admin row.
 */
export async function seedAdmin(
    database: NodePgDatabase,
    overrides: Partial<typeof admin.$inferInsert> = {},
): Promise<typeof admin.$inferSelect> {
    const id = uuidv7(),
        [account] = await database
            .insert(admin)
            .values({
                id,
                name: 'Test Admin',
                email: `${id}@example.test`,
                ...overrides,
            })
            .returning();

    assert(account);

    return account;
}
