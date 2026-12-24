/**
 * @file eslint.config.spec.ts
 * @description Verifies project-specific lint behavior and the alignment of boundary elements with their barrels.
 */

import { ESLint, type Linter } from 'eslint';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import tseslint from 'typescript-eslint';
import { beforeEach, describe, expect, it } from 'vitest';

describe('eslint.config.mjs', () => {
    describe('core and shared concerns', () => {
        /**
         * Discovers folders whose barrels and boundary declarations must stay aligned.
         *
         * @param directory Directory to inspect relative to the repository root.
         * @returns The names of the immediate subdirectories.
         */
        function listFolders(directory: string): readonly string[] {
            return readdirSync(directory, { withFileTypes: true })
                .filter((entry) => entry.isDirectory())
                .map((entry) => entry.name);
        }

        it('keeps core and shared boundary patterns aligned with the on-disk concerns and shelves', async () => {
            const config = (await new ESLint().calculateConfigForFile('src/core/http/index.ts')) as Linter.Config,
                elements: unknown = config.settings?.['boundaries/elements'],
                pillars = ['src/core', 'src/shared'] as const;

            expect(Array.isArray(elements)).toBe(true);

            const expected = pillars.flatMap((pillar) =>
                    listFolders(pillar).map((folder) => {
                        const path = join(pillar, folder);

                        return existsSync(join(path, 'index.ts')) ? path : `${path}/*`;
                    }),
                ),
                declared = Array.isArray(elements)
                    ? elements.flatMap((element: unknown) => {
                          if (typeof element !== 'object' || element === null || !('pattern' in element)) {
                              return [];
                          }

                          const { pattern } = element;

                          return typeof pattern === 'string' &&
                              pillars.some((pillar) => pattern.startsWith(`${pillar}/`))
                              ? [pattern]
                              : [];
                      })
                    : [];

            expect(declared.sort()).toEqual(expected.sort());
        });

        it('gives each wildcard-matched capability its own barrel', () => {
            const missing = ['src/core', 'src/shared']
                .flatMap((pillar) => listFolders(pillar).map((folder) => join(pillar, folder)))
                .filter((path) => !existsSync(join(path, 'index.ts')))
                .flatMap((shelf) => listFolders(shelf).map((capability) => join(shelf, capability, 'index.ts')))
                .filter((barrel) => !existsSync(barrel));

            expect(missing).toEqual([]);
        });
    });

    describe('lint scope', () => {
        it.each([
            'dist/probe.js',
            '.act-artifacts/probe.js',
            '.vitest-cache/probe.js',
            '.vitest-cache-e2e/probe.js',
            'node_modules/probe.js',
            'coverage/probe.js',
        ])('ignores generated or dependency output at %s', async (filePath) => {
            await expect(new ESLint().isPathIgnored(filePath)).resolves.toBe(true);
        });

        it.each([
            'eslint.config.mjs',
            '.lintstagedrc.js',
            'script/spectral-unicode.mjs',
            'infrastructure/script/check-plan-guards.mjs',
            'infrastructure/script/provision-ssm-secrets.mjs',
            'infrastructure/script/publish-ecr-images.mjs',
        ])('runs syntax-based rules without a TypeScript program for %s', async (filePath) => {
            const [result] = await new ESLint().lintText('debugger;\nPromise.resolve();\n', { filePath });

            expect(result?.messages.map(({ ruleId }) => ruleId)).toEqual(['no-debugger']);
        });

        // Loading the full TypeScript project can take longer while the other test files run.
        it('keeps type-aware rules enabled for project TypeScript', { timeout: 60_000 }, async () => {
            // Automatic single-run mode reads the file from disk instead of using the lintText input.
            const [result] = await new ESLint({
                overrideConfig: {
                    languageOptions: {
                        parserOptions: { disallowAutomaticSingleRunInference: true },
                    },
                },
            }).lintText('Promise.resolve();\n', { filePath: 'eslint.config.spec.ts' });

            expect(result?.messages.map(({ ruleId }) => ruleId)).toEqual(['@typescript-eslint/no-floating-promises']);
        });
    });

    describe('architectural rules', () => {
        /**
         * Loads the production rules for each synthetic filename without requiring a TypeScript program.
         */
        let eslint: ESLint;

        /**
         * Lints one fixture and returns the error rules that actually rejected it.
         *
         * @param filePath Source path that determines the effective ESLint configuration.
         * @param source Fixture code to lint.
         * @returns Rule IDs emitted for the fixture.
         */
        async function lintSource(filePath: string, source: string): Promise<readonly (string | null)[]> {
            const results = await eslint.lintText(source, { filePath });

            expect(results).toHaveLength(1);
            expect(results[0]?.warningCount).toBe(0);

            return results[0]?.messages.map(({ ruleId }) => ruleId).sort() ?? [];
        }

        beforeEach(() => {
            // Synthetic files have no TypeScript program and their formatting is irrelevant to import policy.
            eslint = new ESLint({
                overrideConfig: [tseslint.configs.disableTypeChecked, { rules: { 'prettier/prettier': 'off' } }],
            });
        });

        describe('module-owned vocabulary', () => {
            /**
             * Existing module vocabulary gives the resolver a real nested target.
             */
            const vocabulary = 'src/module/admin/shared/admin-audit';

            it.each([
                'domain/aggregate/probe.ts',
                'application/query/probe.ts',
                'infrastructure/adapter/probe.ts',
                'presentation/dto/probe.ts',
                'shared/nested/probe.ts',
                'admin.facade.ts',
                'admin.module.ts',
            ])('allows an owning module file to import its vocabulary from %s', async (path) => {
                expect(await lintSource(`src/module/admin/${path}`, `import '${vocabulary}';`)).toEqual([]);
            });

            it.each([
                'src/module/user/domain/probe.ts',
                'src/module/user/application/probe.ts',
                'src/module/user/infrastructure/probe.ts',
                'src/module/user/presentation/probe.ts',
                'src/module/user/shared/probe.ts',
                'src/module/user/user.facade.ts',
                'src/module/user/user.module.ts',
                'src/module/admin/index.ts',
                'src/core/cqrs/probe.ts',
                'src/core/http/probe.ts',
                'src/shared/domain/principal/probe.ts',
                'src/tracing.ts',
            ])('rejects imports of private module vocabulary from %s', async (filePath) => {
                expect(await lintSource(filePath, `import '${vocabulary}';`)).toEqual(['boundaries/dependencies']);
            });

            it.each([
                [
                    'type import',
                    `import type { AdminAuditAction } from '${vocabulary}'; export type Audit = typeof AdminAuditAction;`,
                ],
                ['re-export', `export { AdminAuditAction } from '${vocabulary}';`],
            ])('applies the same ownership rule to a %s', async (_, source) => {
                expect(await lintSource('src/module/admin/application/probe.ts', source)).toEqual([]);
                expect(await lintSource('src/module/user/application/probe.ts', source)).toEqual([
                    'boundaries/dependencies',
                ]);
            });
        });

        describe('layer dependencies and public entry points', () => {
            it.each([
                ['src/shared/domain/principal/probe.ts', 'src/shared/exception'],
                ['src/module/admin/shared/probe.ts', 'src/shared/domain/principal'],
                ['src/module/admin/domain/probe.ts', 'src/module/admin/domain/aggregate/admin.aggregate'],
                ['src/core/http/probe.ts', 'src/core/config'],
                ['src/core/cqrs/probe.ts', 'src/core/cache'],
                ['src/module/admin/application/probe.ts', 'src/core/cqrs'],
                ['src/module/admin/presentation/probe.ts', 'src/module/admin/application/query/list-admins/query'],
                ['src/module/admin/infrastructure/probe.ts', 'src/module/user'],
                ['src/module/admin/admin.facade.ts', 'src/core/cqrs'],
                ['src/module/admin/admin.facade.ts', 'src/module/admin/application/query/list-admins/query'],
                ['src/module/admin/index.ts', 'src/module/admin/admin.facade'],
                ['src/module/admin/index.ts', 'src/module/admin/admin.module'],
                ['src/module/admin/admin.module.ts', 'src/module/admin/infrastructure/admin.schema'],
                ['src/module/admin/admin.module.ts', 'src/core/http'],
                ['src/core/http/probe.ts', 'src/core/http/validation/pipe/not-empty-body.pipe'],
                ['src/tracing.ts', 'src/core/config'],
            ])('allows %s to import %s', async (filePath, target) => {
                expect(await lintSource(filePath, `import '${target}';`)).toEqual([]);
            });

            it.each([
                ['src/shared/domain/principal/probe.ts', 'src/core/config'],
                ['src/core/http/probe.ts', 'src/module/admin'],
                ['src/module/admin/shared/probe.ts', 'src/module/admin'],
                ['src/module/admin/shared/probe.ts', 'src/module/admin/domain/aggregate/admin.aggregate'],
                ['src/module/admin/shared/probe.ts', 'src/core/cqrs'],
                ['src/module/admin/domain/probe.ts', 'src/core/config'],
                ['src/module/user/domain/probe.ts', 'src/module/admin/domain/aggregate/admin.aggregate'],
                ['src/module/admin/application/probe.ts', 'src/module/admin/infrastructure/admin.schema'],
                ['src/module/admin/presentation/probe.ts', 'src/module/admin/domain/aggregate/admin.aggregate'],
                ['src/module/user/presentation/probe.ts', 'src/module/admin/application/query/list-admins/query'],
                ['src/module/admin/infrastructure/probe.ts', 'src/module/user/infrastructure/user.schema'],
                ['src/module/admin/infrastructure/probe.ts', 'src/module/user/user.facade'],
                ['src/module/admin/admin.facade.ts', 'src/core/http'],
                ['src/module/admin/index.ts', 'src/module/admin/application/query/list-admins/query'],
                ['src/module/admin/index.ts', 'src/module/user/user.facade'],
                ['src/module/admin/admin.module.ts', 'src/module/user/infrastructure/user.schema'],
                ['src/module/admin/application/probe.ts', 'src/core/cqrs/query.pipeline'],
                ['src/module/admin/presentation/probe.ts', 'src/core/http/validation/pipe/not-empty-body.pipe'],
                ['src/module/admin/domain/probe.ts', 'src/shared/domain/principal/permission.enum'],
            ])('denies %s access to %s', async (filePath, target) => {
                expect(await lintSource(filePath, `import '${target}';`)).toEqual(['boundaries/dependencies']);
            });
        });

        describe('test-only imports', () => {
            it.each([
                'src/core/http/probe.spec.ts',
                'src/core/cqrs/probe.spec.ts',
                'src/module/health/presentation/controller/probe.spec.ts',
            ])('allows %s to use the shared Nest setup helper', async (filePath) => {
                expect(await lintSource(filePath, "import 'test/shared/test-module';")).toEqual([]);
            });

            it('rejects the shared Nest setup helper from production code', async () => {
                expect(await lintSource('src/core/http/probe.ts', "import 'test/shared/test-module';")).toEqual([
                    'boundaries/dependencies',
                    'no-restricted-imports',
                ]);
            });

            it('rejects other test support from a co-located spec', async () => {
                expect(await lintSource('src/core/http/probe.spec.ts', "import 'test/shared/test-app';")).toEqual([
                    'boundaries/dependencies',
                    'no-restricted-imports',
                ]);
            });

            it('rejects the shared Nest setup helper from a domain spec', async () => {
                expect(
                    await lintSource('src/module/admin/domain/probe.spec.ts', "import 'test/shared/test-module';"),
                ).toEqual(['boundaries/dependencies']);
            });

            it.each([
                'src/shared/domain/principal/probe',
                'src/module/admin/domain/aggregate/probe',
                'src/module/admin/shared/nested/probe',
            ])('allows Vitest only in the co-located spec at %s', async (path) => {
                expect(await lintSource(`${path}.spec.ts`, "import 'vitest';")).toEqual([]);
                expect(await lintSource(`${path}.ts`, "import 'vitest';")).toEqual([
                    'boundaries/dependencies',
                    'import-x/no-extraneous-dependencies',
                ]);
            });

            it.each([
                'src/shared/domain/principal/probe.spec.ts',
                'src/module/admin/domain/aggregate/probe.spec.ts',
                'src/module/admin/shared/nested/probe.spec.ts',
            ])('still excludes other npm packages from %s', async (filePath) => {
                expect(await lintSource(filePath, "import '@nestjs/common';")).toEqual(['boundaries/dependencies']);
            });

            it.each([
                'src/shared/domain/principal/probe.ts',
                'src/module/admin/domain/aggregate/probe.ts',
                'src/module/admin/shared/probe.ts',
            ])('allows Node built-ins from %s', async (filePath) => {
                expect(await lintSource(filePath, "import 'node:crypto';")).toEqual([]);
            });

            it('rejects a dev dependency in a production file even when its layer permits npm imports', async () => {
                expect(await lintSource('src/core/http/probe.ts', "import 'vitest';")).toEqual([
                    'import-x/no-extraneous-dependencies',
                ]);
                expect(await lintSource('src/core/http/probe.spec.ts', "import 'vitest';")).toEqual([]);
            });

            it.each(['test/core/doc/probe.e2e-spec.ts', 'test/shared/probe.ts'])(
                'allows dev dependencies in %s',
                async (filePath) => {
                    expect(await lintSource(filePath, "import '@fastify/ajv-compiler';")).toEqual([]);
                },
            );

            it.each([
                ['instrument', 'tracing'],
                ['tracing', 'instrument'],
            ])('allows the %s spec to import its own bootstrap file only', async (name, other) => {
                expect(await lintSource(`src/${name}.spec.ts`, `import 'src/${name}';`)).toEqual([]);
                expect(await lintSource(`src/${name}.spec.ts`, `import 'src/${other}';`)).toEqual([
                    'boundaries/dependencies',
                ]);
                expect(await lintSource(`src/${other}.ts`, `import 'src/${name}';`)).toEqual([
                    'boundaries/dependencies',
                ]);
            });

            it.each([
                ['src/db-migrate.cli.ts', 'src/core/config'],
                ['src/db-migrate.cli.ts', 'src/core/observability/logger'],
                ['src/db-migrate.cli.ts', 'src/shared/exception'],
                ['src/pg-boss-provision.cli.ts', 'src/core/config'],
                ['src/pg-boss-provision.cli.ts', 'src/core/job-queue'],
                ['src/pg-boss-provision.cli.ts', 'src/shared/domain/admin'],
                ['src/pg-boss-provision.cli.ts', 'src/shared/domain/user'],
                ['src/pg-boss-provision.cli.ts', 'src/module/admin/domain/job/admin-job-queue.enum'],
                ['src/pg-boss-provision.cli.ts', 'src/module/user/domain/job/user-job-queue.enum'],
            ])('allows migration CLI %s to import %s', async (filePath, target) => {
                expect(await lintSource(filePath, `import '${target}';`)).toEqual([]);
            });

            it.each([
                ['src/db-migrate.cli.ts', 'src/core/job-queue'],
                ['src/db-migrate.cli.ts', 'src/module/admin/domain/job/admin-job-queue.enum'],
                ['src/pg-boss-provision.cli.ts', 'src/module/admin/shared/admin-audit'],
                ['src/pg-boss-provision.cli.ts', 'src/module/admin'],
                ['src/core/http/probe.ts', 'src/db-migrate.cli'],
                ['src/core/http/probe.ts', 'src/pg-boss-provision.cli'],
            ])('denies %s access to %s around migration CLI boundaries', async (filePath, target) => {
                expect(await lintSource(filePath, `import '${target}';`)).toEqual(['boundaries/dependencies']);
            });

            it.each([
                ['db-migrate', 'pg-boss-provision'],
                ['pg-boss-provision', 'db-migrate'],
            ])('allows the %s CLI spec to import its own CLI file only', async (name, other) => {
                expect(await lintSource(`src/${name}.cli.spec.ts`, `import 'src/${name}.cli';`)).toEqual([]);
                expect(await lintSource(`src/${name}.cli.spec.ts`, `import 'src/${other}.cli';`)).toEqual([
                    'boundaries/dependencies',
                ]);
                expect(await lintSource(`src/${other}.cli.ts`, `import 'src/${name}.cli';`)).toEqual([
                    'boundaries/dependencies',
                ]);
            });
        });

        describe('import graph integrity', () => {
            it.each(['src/main', 'src/app.module'])('exempts %s as a source but forbids importing it', async (root) => {
                expect(await lintSource(`${root}.ts`, "import 'src/module/admin';")).toEqual([]);
                expect(await lintSource('src/core/http/probe.ts', `import '${root}';`)).toEqual([
                    'boundaries/no-ignored',
                ]);
            });

            it('rejects unresolved import targets', async () => {
                expect(
                    await lintSource('src/core/http/probe.ts', "import 'src/core/http/unresolvable-probe';"),
                ).toEqual(['import-x/no-unresolved']);
            });

            it('rejects both unclassified source files and resolved unclassified import targets', async () => {
                const directory = mkdtempSync('src/eslint-config-fixture-'),
                    target = join(directory, 'probe.ts');

                try {
                    writeFileSync(target, 'export {};\n');

                    expect(await lintSource(target, 'export {};')).toEqual(['boundaries/no-unknown-files']);
                    expect(await lintSource('src/core/http/probe.ts', `import '${target}';`)).toEqual([
                        'boundaries/no-unknown',
                    ]);
                } finally {
                    rmSync(directory, { recursive: true });
                }
            });

            it('rejects a cycle inside one concern while accepting an acyclic import', async () => {
                const directory = mkdtempSync('src/core/http/eslint-config-fixture-'),
                    first = join(directory, 'first.ts'),
                    second = join(directory, 'second.ts'),
                    leaf = join(directory, 'leaf.ts'),
                    source = `import { second } from '${second}';\nexport const first = (): number => second();\n`;

                try {
                    writeFileSync(first, source);
                    writeFileSync(
                        second,
                        `import { first } from '${first}';\nexport const second = (): number => first();\n`,
                    );
                    writeFileSync(leaf, 'export const value = 1;\n');

                    expect(await lintSource(first, source)).toEqual(['import-x/no-cycle']);
                    expect(
                        await lintSource(first, `import { value } from '${leaf}'; export const first = value;`),
                    ).toEqual([]);
                } finally {
                    rmSync(directory, { recursive: true });
                }
            });

            it('rejects imports of the source file itself', async () => {
                expect(await lintSource('src/core/http/index.ts', "import 'src/core/http';")).toEqual([
                    'import-x/no-self-import',
                ]);
            });

            it.each([
                ['src/core/http/probe.ts', '.'],
                ['src/core/http/interceptor/probe.ts', '..'],
                ['src/core/http/interceptor/probe.ts', './response.interceptor'],
                ['src/core/http/interceptor/probe.ts', '../validation/pipe/not-empty-body.pipe'],
                ['test/core/exception/filter/probe.e2e-spec.ts', './global-exception.filter.fixture'],
            ])('rejects relative import %s → %s', async (filePath, target) => {
                expect(await lintSource(filePath, `import '${target}';`)).toEqual(['no-restricted-imports']);
            });
        });

        describe('E2E imports', () => {
            it('allows E2E specs to import shared support', async () => {
                expect(
                    await lintSource('test/core/http/caching/probe.e2e-spec.ts', "import 'test/shared/test-app';"),
                ).toEqual([]);
            });

            it.each(['test/shared/test-app.ts', 'test/contract/start-contract-app.ts'])(
                'allows %s to import the application module',
                async (filePath) => {
                    expect(await lintSource(filePath, "import 'src/app.module';")).toEqual([]);
                },
            );

            it('denies direct access to the application module from an E2E spec', async () => {
                expect(
                    await lintSource('test/core/http/caching/probe.e2e-spec.ts', "import 'src/app.module';"),
                ).toEqual(['boundaries/dependencies']);
            });

            it.each(['src/core/http/caching/hook/http-cache.hook.spec', 'test/core/http/caching/http-cache.e2e-spec'])(
                'denies importing the spec at %s',
                async (target) => {
                    expect(
                        await lintSource('test/core/exception/filter/probe.e2e-spec.ts', `import '${target}';`),
                    ).toEqual(['boundaries/dependencies', 'no-restricted-imports']);
                },
            );

            it('denies importing E2E support from source files', async () => {
                expect(await lintSource('src/core/http/probe.ts', "import 'test/shared/test-app';")).toEqual([
                    'boundaries/dependencies',
                    'no-restricted-imports',
                ]);
            });
        });
    });
});
