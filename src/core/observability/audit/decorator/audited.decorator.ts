/**
 * @file audited.decorator.ts
 * @description Decorator marking a read/disclosure endpoint as audit-worthy.
 */

import { SetMetadata } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { AuditAction } from 'src/shared/domain/audit';

/**
 * Metadata key under which the audited action is stored for the interceptor to read.
 */
export const KEY_DECORATOR_AUDITED = 'KEY_DECORATOR_AUDITED';

/**
 * Marks a controller action whose successful execution must produce an audit record.
 *
 * ONLY for endpoints that disclose data and write nothing — the interceptor records the
 * disclosure. NEVER on a mutating endpoint: that record is the command handler's, written beside
 * the entity write. Machine-unenforceable; a code-review rule.
 *
 * @param action The audit action recorded when the decorated handler completes successfully.
 * @returns A decorator storing the action as route metadata for the audit interceptor.
 */
export const Audited = (action: AuditAction) => SetMetadata(KEY_DECORATOR_AUDITED, action);

/**
 * Reads whether either declaration level marks an endpoint with `@Audited`.
 *
 * @param reflector Reads the decorator metadata.
 * @param controller Controller owning the endpoint.
 * @param handler Endpoint method.
 * @returns Whether successful execution records an audit entry.
 */
export function isAuditedRoute(
    reflector: Reflector,
    controller: Parameters<Reflector['get']>[1],
    handler: Parameters<Reflector['get']>[1],
): boolean {
    return (
        reflector.getAllAndOverride<AuditAction | undefined>(KEY_DECORATOR_AUDITED, [handler, controller]) !== undefined
    );
}
