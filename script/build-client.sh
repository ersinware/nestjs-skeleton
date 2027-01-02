#!/bin/sh
set -eu

npm run build:doc

found=0

for spec in dist/docs/swagger-v*.json; do
    [ -e "$spec" ] || continue

    found=1
    
    version="${spec#dist/docs/swagger-v}"
    version="${version%.json}"

    openapi-typescript "$spec" -o "dist/docs/api-client-v${version}.ts"
done

if [ "$found" -eq 0 ]; then
    printf 'No OpenAPI specification files found in dist/docs.\n' >&2

    exit 1
fi
