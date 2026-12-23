/**
 * @file doc.config.ts
 * @description Configuration for Swagger and Scalar API documentation: version metadata, tag
 * descriptions, and document-wide identity (contact, license). All doc-facing text lives
 * here so the generator stays free of project identity.
 */

import { type APIVersion, DEFAULT_API_VERSION, VERSION_1 } from 'src/core/config';

/**
 * Contact block rendered on every generated OpenAPI document.
 */
export const DOC_CONTACT = {
    name: 'Ersin Karaer',
    url: 'https://ersinkaraer.com',
    email: 'me@ersinkaraer.com',
} as const;

/**
 * License block rendered on every generated OpenAPI document.
 */
export const DOC_LICENSE = {
    name: 'MIT',
    url: 'https://opensource.org/licenses/MIT',
} as const;

/**
 * OpenAPI server entry describing a reachable base URL for the API.
 */
export type DocServer = {
    /**
     * Base URL of the API server.
     */
    readonly url: string;

    /**
     * Human-readable description of the server environment.
     */
    readonly description: string;
};

/**
 * Type representing allowed OpenAPI tag names.
 */
type APITag = 'health' | 'auth' | 'user' | 'admin' | 'audit-trail' | 'job-queue-operations';

/**
 * OpenAPI configuration details for each active version. Keyed by APIVersion, so activating a new
 * version fails compilation until its entry — including every tag description — is provided.
 */
export const VERSION_CONFIG: Readonly<
    Record<
        APIVersion,
        {
            readonly title: string;
            readonly description: string;
            readonly tags: Readonly<Record<APITag, string>>;
        }
    >
> = {
    [VERSION_1]: {
        title: 'Skeleton API V1',
        description: 'Core API features.',
        tags: {
            health: 'System health monitoring.',
            auth: 'Authentication and session operations.',
            user: 'User management and profile operations.',
            admin: 'Administrative operations.',
            'audit-trail': 'Read-only operator view of the audit trail.',
            'job-queue-operations': 'Restricted dead-letter queue operations.',
        },
    },
} as const;

/**
 * Names the OpenAPI JSON artifact consistently for producers and consumers.
 *
 * @param version API version described by the artifact when different from the default.
 * @returns The versioned Swagger JSON filename.
 */
export function getSwaggerJsonFilename(version: APIVersion = DEFAULT_API_VERSION): string {
    return `swagger-v${version}.json`;
}
