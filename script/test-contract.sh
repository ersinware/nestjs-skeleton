#!/bin/sh
set -eu

found=0

for spec in dist/docs/swagger-v*.json; do
    [ -e "$spec" ] || continue

    found=1

    schemathesis run "$spec" --url http://localhost:3000 --checks not_a_server_error --suppress-health-check=filter_too_much
done

if [ "$found" -eq 0 ]; then
    printf 'No OpenAPI specification files found in dist/docs.\n' >&2
    
    exit 1
fi
