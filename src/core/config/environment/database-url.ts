/**
 * @file database-url.ts
 * @description Resolves the database writer URL for migration and provisioning commands.
 */

import { existsSync } from 'node:fs';
import { resolveEnvFilePath } from 'src/core/config/environment/env-file.util';
import { ENV } from 'src/core/config/environment/env.constant';
import { SystemException } from 'src/shared/exception';

/**
 * Falls back to the selected dotenv file and resolves the Compose hostname for host-side commands.
 *
 * @returns Writer connection URL for migration and provisioning
 * @throws {SystemException} When DATABASE_URL is missing
 */
export function resolveDatabaseUrl(): string {
    if (process.env[ENV.DATABASE_URL] === undefined) {
        const envFile = resolveEnvFilePath();
        if (existsSync(envFile)) {
            process.loadEnvFile(envFile);
        }
    }

    const databaseUrl = process.env[ENV.DATABASE_URL];
    if (!databaseUrl) {
        throw new SystemException(`${ENV.DATABASE_URL} environment variable is not defined.`, {
            context: { class: 'database-url.ts', method: resolveDatabaseUrl.name },
        });
    }

    return existsSync('/.dockerenv') ? databaseUrl : databaseUrl.replace('@postgres:', '@127.0.0.1:');
}
