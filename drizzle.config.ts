import 'reflect-metadata'; // Must be first to support class-validator decorators loaded via src/core/config

import { defineConfig } from 'drizzle-kit';
import { ENV } from './src/core/config';

const databaseUrl = process.env[ENV.DATABASE_URL];

export default defineConfig({
    // Discover application-owned tables only; pg-boss manages its own pgboss schema.
    schema: ['./src/module/*/infrastructure/*.schema.ts', './src/core/**/*.schema.ts'],
    out: './drizzle',
    dialect: 'postgresql',
    // push only touches schemas listed here (default: public only); every bounded context's logical schema must be listed.
    schemaFilter: ['public', 'admin', 'audit', 'idempotency', 'user'],
    ...(databaseUrl && { dbCredentials: { url: databaseUrl } }),
    verbose: true,
    strict: true,
});
