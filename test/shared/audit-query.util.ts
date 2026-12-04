/**
 * @file audit-query.util.ts
 * @description Reads persisted audit evidence for E2E assertions.
 */

import { and, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { audit } from 'src/core/observability/audit';
import type { AuditAction } from 'src/shared/domain/audit';

/**
 * Reads the committed records for an actor and audit action.
 *
 * @param database Scenario's primary database client.
 * @param actorId Principal associated with the request.
 * @param action Audit action to observe.
 * @returns Matching audit records.
 */
export function readAudit(
    database: NodePgDatabase,
    actorId: string,
    action: AuditAction,
): Promise<readonly (typeof audit.$inferSelect)[]> {
    return database
        .select()
        .from(audit)
        .where(and(eq(audit.actorId, actorId), eq(audit.action, action)));
}

/**
 * Reads all committed audit records for an action in chronological ID order.
 *
 * @param database Scenario's primary database client.
 * @param action Audit action to observe.
 * @returns Matching audit records.
 */
export function readAuditRecordsByAction(
    database: NodePgDatabase,
    action: AuditAction,
): Promise<readonly (typeof audit.$inferSelect)[]> {
    return database.select().from(audit).where(eq(audit.action, action)).orderBy(audit.id);
}
