#!/bin/sh
set -eu

if ! generation_output=$(npm run --silent drizzle:generate </dev/null 2>&1); then
    printf '%s\n' "$generation_output" >&2

    exit 1
fi

printf '%s\n' "$generation_output"

migration_changes=$(git status --porcelain --untracked-files=all -- drizzle/)
if [ -n "$migration_changes" ]; then
    printf 'Drizzle migration files differ from the checked-in history. Generate and commit the migration SQL and metadata together.\n%s\n' "$migration_changes" >&2

    exit 1
fi

# Drizzle Kit can report generation errors without returning a nonzero exit status.
if ! printf '%s\n' "$generation_output" | grep -Fq 'No schema changes, nothing to migrate'; then
    printf '%s\n' 'Drizzle Kit did not confirm that the schema matches the latest snapshot.' >&2
    
    exit 1
fi
