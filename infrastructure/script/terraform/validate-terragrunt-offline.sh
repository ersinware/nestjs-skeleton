#!/usr/bin/env bash
set -euo pipefail

validated=0

for env_dir in infrastructure/environments/*/; do
    [ -d "${env_dir}" ] || continue

    env_name="$(basename "${env_dir}")"
    env_file="${env_dir}.env.example"

    if [ ! -f "${env_file}" ]; then
        echo "Error: missing ${env_file}" >&2

        exit 1
    fi

    (
        set -a
        source "${env_file}"
        set +a

        for layer_dir in "${env_dir}"*/; do
            [ -f "${layer_dir}terragrunt.hcl" ] || continue

            layer="$(basename "${layer_dir}")"
            echo "Validating ${env_name}/${layer}..."
            
            terragrunt init -backend=false -input=false --working-dir "${layer_dir%/}"
            terragrunt validate --no-auto-init --working-dir "${layer_dir%/}"
        done
    )

    validated=$((validated + 1))
done

if [ "${validated}" -eq 0 ]; then
    echo "Error: no environments found under infrastructure/environments/." >&2

    exit 1
fi
