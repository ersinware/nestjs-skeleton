#!/usr/bin/env bash
set -euo pipefail

case "$(uname -m)" in
    aarch64|arm64)
        TERRAGRUNT_ARCH="arm64"
        EXPECTED_SHA256="${TERRAGRUNT_SHA256:-}"
        ;;
    x86_64|amd64)
        TERRAGRUNT_ARCH="amd64"
        EXPECTED_SHA256="${TERRAGRUNT_SHA256_AMD64:-}"
        ;;
    *)
        echo "Unsupported architecture: $(uname -m)" >&2

        exit 1
        ;;
esac

if [ -z "${EXPECTED_SHA256}" ]; then
    echo "Missing SHA256 checksum for Terragrunt ${TERRAGRUNT_ARCH}." >&2

    exit 1
fi

TARGET_BIN="${RUNNER_TEMP:-/tmp}/terragrunt"

curl -fsSL -o "${TARGET_BIN}" "https://github.com/gruntwork-io/terragrunt/releases/download/v${TERRAGRUNT_VERSION}/terragrunt_linux_${TERRAGRUNT_ARCH}"

echo "${EXPECTED_SHA256}  ${TARGET_BIN}" | sha256sum -c -

chmod +x "${TARGET_BIN}"
sudo mv "${TARGET_BIN}" /usr/local/bin/terragrunt

terragrunt --version
