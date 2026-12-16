#!/usr/bin/env bash
# Idempotently ensures required AWS SSM Parameter Store SecureString secrets exist
# without ever replacing existing parameters or printing secret values.

set -euo pipefail
umask 077

usage() {
  cat >&2 <<'EOF'
Usage:
  ensure-ssm-secrets.sh --mode pre-rds \
    --project <project> \
    --environment <env> \
    --region <region>

  ensure-ssm-secrets.sh --mode post-rds \
    --project <project> \
    --environment <env> \
    --region <region> \
    --writer-endpoint <host> \
    --reader-endpoint <host> \
    --db-name <name> \
    [--port <port>]
EOF
}

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    printf 'Error: required command not found: %s\n' "$1" >&2
    exit 1
  fi
}

generate_rds_master_password() {
  python3 -c '
import secrets
alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#$%^&*()-_=+"
print("".join(secrets.choice(alphabet) for _ in range(32)), end="")
'
}

generate_uri_safe_password() {
  python3 -c '
import secrets
alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._~-"
print("".join(secrets.choice(alphabet) for _ in range(32)), end="")
'
}

generate_hex_secret() {
  openssl rand -hex 32 | tr -d '\n'
}

ensure_ssm_secure_string() {
  local path="$1"
  local generator="$2"
  local region="$3"
  local project="$4"
  local environment="$5"
  local err_out=""
  local secret_value=""

  if err_out=$(aws ssm get-parameter --name "$path" --region "$region" 2>&1 >/dev/null); then
    printf '[SKIP] %s (already exists)\n' "$path"
    return 0
  fi

  if [[ "$err_out" != *"ParameterNotFound"* ]]; then
    printf 'Error: failed to inspect SSM parameter %s: %s\n' "$path" "$err_out" >&2
    return 1
  fi

  case "$generator" in
    rds_master_password)
      secret_value=$(generate_rds_master_password)
      ;;
    hex_32)
      secret_value=$(generate_hex_secret)
      ;;
    db_url)
      local db_role="$6"
      local db_endpoint="$7"
      local db_port="$8"
      local db_name="$9"
      local role_password=""
      role_password=$(generate_uri_safe_password)
      secret_value="postgres://${db_role}:${role_password}@${db_endpoint}:${db_port}/${db_name}"
      unset role_password
      ;;
    *)
      printf 'Error: unknown secret generator: %s\n' "$generator" >&2
      return 1
      ;;
  esac

  aws ssm put-parameter \
    --name "$path" \
    --region "$region" \
    --type SecureString \
    --tier Standard \
    --no-overwrite \
    --tags "Key=Project,Value=${project}" "Key=Environment,Value=${environment}" \
    --value "$secret_value" >/dev/null

  unset secret_value
  printf '[CREATED] %s\n' "$path"
}

main() {
  local mode=""
  local project=""
  local environment=""
  local region=""
  local writer_endpoint=""
  local reader_endpoint=""
  local db_name=""
  local port="5432"

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --mode|--project|--environment|--region|--writer-endpoint|--reader-endpoint|--db-name|--port)
        if [[ $# -lt 2 ]]; then
          printf 'Error: missing value for %s\n' "$1" >&2
          usage
          exit 1
        fi
        case "$1" in
          --mode) mode="$2" ;;
          --project) project="$2" ;;
          --environment) environment="$2" ;;
          --region) region="$2" ;;
          --writer-endpoint) writer_endpoint="$2" ;;
          --reader-endpoint) reader_endpoint="$2" ;;
          --db-name) db_name="$2" ;;
          --port) port="$2" ;;
        esac
        shift 2
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        printf 'Error: unknown argument: %s\n' "$1" >&2
        usage
        exit 1
        ;;
    esac
  done

  if [[ -z "$mode" || -z "$project" || -z "$environment" || -z "$region" ]]; then
    printf 'Error: --mode, --project, --environment, and --region are required.\n' >&2
    usage
    exit 1
  fi

  if [[ "$mode" != "pre-rds" && "$mode" != "post-rds" ]]; then
    printf 'Error: --mode must be "pre-rds" or "post-rds".\n' >&2
    usage
    exit 1
  fi

  require_cmd aws
  require_cmd openssl
  require_cmd python3

  local prefix="/${project}/${environment}"

  if [[ "$mode" == "pre-rds" ]]; then
    ensure_ssm_secure_string "${prefix}/db/master-password" "rds_master_password" "$region" "$project" "$environment"

    local app_secret_names=(
      "app/hashing-key"
      "app/jwt-access-secret"
      "app/jwt-refresh-secret"
      "app/jwt-invite-secret"
      "app/jwt-activation-secret"
      "app/jwt-upload-secret"
      "app/jwt-email-confirm-secret"
    )

    local name
    for name in "${app_secret_names[@]}"; do
      ensure_ssm_secure_string "${prefix}/${name}" "hex_32" "$region" "$project" "$environment"
    done
  else
    if [[ -z "$writer_endpoint" || -z "$reader_endpoint" || -z "$db_name" ]]; then
      printf 'Error: --writer-endpoint, --reader-endpoint, and --db-name are required for --mode post-rds.\n' >&2
      usage
      exit 1
    fi

    if [[ ! "$port" =~ ^[0-9]+$ ]] || (( port < 1 || port > 65535 )); then
      printf 'Error: --port must be a valid TCP port (1-65535).\n' >&2
      exit 1
    fi

    ensure_ssm_secure_string "${prefix}/db/migration-url" "db_url" "$region" "$project" "$environment" "app_migration" "$writer_endpoint" "$port" "$db_name"
    ensure_ssm_secure_string "${prefix}/db/runtime-url" "db_url" "$region" "$project" "$environment" "app_runtime" "$writer_endpoint" "$port" "$db_name"
    ensure_ssm_secure_string "${prefix}/db/replica-url" "db_url" "$region" "$project" "$environment" "app_replica" "$reader_endpoint" "$port" "$db_name"
  fi
}

main "$@"
