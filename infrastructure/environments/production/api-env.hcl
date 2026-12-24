locals {
  valkey_port            = 6379
  otel_collector_address = "127.0.0.1:4318"

  api_env = {
    # App
    PORT         = 3000
    NODE_ENV     = "production"
    SERVICE_NAME = "api"

    # Database & Job Queue
    DATABASE_POOL_SIZE            = 10
    DATABASE_REPLICA_POOL_SIZE    = 15
    DATABASE_CONNECT_TIMEOUT      = 5
    DATABASE_STATEMENT_TIMEOUT    = 5
    DATABASE_QUERY_TIMEOUT        = 7
    DATABASE_IDLE_TIMEOUT         = 30
    DATABASE_MAX_LIFETIME         = 1800
    JOB_QUEUE_POOL_SIZE           = 15
    JOB_QUEUE_DLQ_MONITOR_ENABLED = "false"

    # Valkey
    REDIS_CACHE_PORT                      = local.valkey_port
    REDIS_CACHE_CONNECT_TIMEOUT           = 5
    REDIS_CACHE_MAX_RETRIES_PER_REQUEST   = 0
    REDIS_CACHE_COMMAND_TIMEOUT           = 0.5
    REDIS_CACHE_KEEP_ALIVE                = 30
    REDIS_SESSION_PORT                    = local.valkey_port
    REDIS_SESSION_CONNECT_TIMEOUT         = 5
    REDIS_SESSION_MAX_RETRIES_PER_REQUEST = 1
    REDIS_SESSION_COMMAND_TIMEOUT         = 2
    REDIS_SESSION_KEEP_ALIVE              = 30
    REDIS_RATE_LIMIT_PORT                 = local.valkey_port
    REDIS_RATE_LIMIT_CONNECT_TIMEOUT      = 5
    REDIS_RATE_LIMIT_COMMAND_TIMEOUT      = 2
    REDIS_RATE_LIMIT_KEEP_ALIVE           = 30

    # Auth & Session
    SESSION_ABSOLUTE_TTL_ADMIN = "8h"
    SESSION_ABSOLUTE_TTL_USER  = "7d"
    SESSION_REFRESH_TTL        = "7d"
    SESSION_ROTATION_GRACE_TTL = "10s"
    JWT_ACCESS_TTL             = "15m"

    # Health
    HEALTH_HEAP_LIMIT_MB = 600
    HEALTH_RSS_LIMIT_MB  = 1024

    # Storage
    STORAGE_REGION          = read_terragrunt_config("env.local.hcl").locals.aws_region
    STORAGE_CONNECT_TIMEOUT = 5
    STORAGE_REQUEST_TIMEOUT = 15

    # Sentry
    SENTRY_ENVIRONMENT = "production"

    # OpenTelemetry
    OTEL_SDK_DISABLED                   = "false"
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT  = "http://${local.otel_collector_address}/v1/traces"
    OTEL_EXPORTER_OTLP_METRICS_ENDPOINT = "http://${local.otel_collector_address}/v1/metrics"
    OTEL_SERVICE_NAME                   = "nestjs-skeleton"
    OTEL_RESOURCE_ATTRIBUTES            = "service.namespace=nestjs-skeleton,deployment.environment.name=production"
    OTEL_NODE_RESOURCE_DETECTORS        = "env,host,process,serviceinstance"
    OTEL_SEMCONV_STABILITY_OPT_IN       = "http"
  }
}
