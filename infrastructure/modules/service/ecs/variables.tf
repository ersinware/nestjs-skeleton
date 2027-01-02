# Core
variable "environment" {
  description = "Target deployment environment name."
  type        = string

  validation {
    condition     = length(trimspace(var.environment)) > 0
    error_message = "environment must be a non-empty string."
  }
}

variable "aws_region" {
  description = "AWS region used for ECR image publishing and SSM parameter ARNs."
  type        = string

  validation {
    condition     = can(regex("^[a-z]{2}(-[a-z]+)+-[0-9]+$", var.aws_region))
    error_message = "aws_region must be a valid AWS region identifier (e.g., eu-north-1)."
  }
}

variable "name_prefix" {
  description = "A project and environment prefix for AWS resource names."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]*[a-z0-9]$", var.name_prefix))
    error_message = "name_prefix must contain lowercase letters, digits or internal hyphens."
  }
}

# Cluster & Service
variable "cluster_name" {
  description = "Name of the ECS cluster hosting the API service."
  type        = string

  validation {
    condition     = can(regex("^[a-zA-Z0-9_-]{1,255}$", var.cluster_name))
    error_message = "cluster_name must be 1 to 255 letters, numbers, underscores, or hyphens."
  }
}

variable "cluster_arn" {
  description = "ARN of the ECS cluster hosting the API service."
  type        = string

  validation {
    condition     = can(regex("^arn:aws:ecs:[a-z]{2}(-[a-z]+)+-[0-9]+:[0-9]{12}:cluster/[a-zA-Z0-9_-]+$", var.cluster_arn))
    error_message = "cluster_arn must be a valid AWS ECS cluster ARN."
  }
}

variable "capacity_provider" {
  description = "Capacity provider associated with the ECS cluster and used by the API service."
  type        = string

  validation {
    condition     = contains(["FARGATE", "FARGATE_SPOT"], var.capacity_provider)
    error_message = "capacity_provider must be a Fargate capacity provider."
  }
}

variable "api_task_family" {
  description = "ECS task definition family name for the API service."
  type        = string

  validation {
    condition     = can(regex("^[a-zA-Z0-9_-]{1,255}$", var.api_task_family))
    error_message = "api_task_family must be 1-255 alphanumeric, hyphen, or underscore characters."
  }
}

variable "api_service_name" {
  description = "An ECS API service name with 1-255 letters, digits, hyphens or underscores."
  type        = string

  validation {
    condition     = can(regex("^[a-zA-Z0-9_-]{1,255}$", var.api_service_name))
    error_message = "api_service_name must be an ECS API service name with 1-255 letters, digits, hyphens or underscores."
  }
}

variable "log_group_prefix" {
  description = "A project-scoped CloudWatch name prefix for ECS log groups."
  type        = string

  validation {
    condition     = can(regex("^/[-a-zA-Z0-9_.#/]+-$", var.log_group_prefix))
    error_message = "log_group_prefix must be a project-scoped CloudWatch name prefix for ECS log groups."
  }
}

# Network & Load Balancing
variable "subnet_ids" {
  description = "Private ECS subnet IDs across distinct Availability Zones."
  type        = list(string)

  validation {
    condition = (
      length(var.subnet_ids) > 0 &&
      length(distinct(var.subnet_ids)) == length(var.subnet_ids) &&
      alltrue([for id in var.subnet_ids : can(regex("^subnet-[0-9a-f]+$", id))])
    )
    error_message = "subnet_ids must contain distinct valid AWS subnet IDs."
  }
}

variable "security_group_id" {
  description = "Security group ID attached to ECS API tasks."
  type        = string

  validation {
    condition     = can(regex("^sg-[0-9a-f]+$", var.security_group_id))
    error_message = "security_group_id must be a valid AWS security group ID."
  }
}

variable "alb_target_group_arn" {
  description = "ARN of the Internal ALB target group receiving traffic for ECS API tasks."
  type        = string

  validation {
    condition     = can(regex("^arn:aws:elasticloadbalancing:[a-z]{2}(-[a-z]+)+-[0-9]+:[0-9]{12}:targetgroup/.+$", var.alb_target_group_arn))
    error_message = "alb_target_group_arn must be a valid AWS ALB target group ARN."
  }
}

variable "alb_listener_arn" {
  description = "ARN of the Internal ALB listener binding the API target group to the load balancer."
  type        = string

  validation {
    condition     = can(regex("^arn:aws:elasticloadbalancing:[a-z]{2}(-[a-z]+)+-[0-9]+:[0-9]{12}:listener/app/.+$", var.alb_listener_arn))
    error_message = "alb_listener_arn must be a valid AWS ALB listener ARN."
  }
}

variable "liveness_path" {
  description = "An absolute HTTP path for the API liveness probe."
  type        = string

  validation {
    condition     = can(regex("^/[a-zA-Z0-9_./-]+$", var.liveness_path))
    error_message = "liveness_path must be an absolute HTTP path for the API liveness probe."
  }
}

variable "trust_proxy" {
  description = "Comma-separated trusted Internal ALB subnet CIDR blocks for Fastify trustProxy."
  type        = string

  validation {
    condition = (
      length(trimspace(var.trust_proxy)) > 0 &&
      var.trust_proxy != "true" &&
      alltrue([
        for cidr in split(",", var.trust_proxy) :
        can(cidrnetmask(cidr)) && cidr != "0.0.0.0/0" && cidr != "::/0"
      ])
    )
    error_message = "trust_proxy must be a comma-separated list of explicit CIDR blocks (never \"true\", 0.0.0.0/0, or ::/0)."
  }
}

# IAM Roles
variable "execution_role_arn" {
  description = "ARN of the ECS API task execution IAM role created in bootstrap."
  type        = string

  validation {
    condition     = can(regex("^arn:aws:iam::[0-9]{12}:role/.+$", var.execution_role_arn))
    error_message = "execution_role_arn must be a valid AWS IAM role ARN."
  }
}

variable "task_role_arn" {
  description = "ARN of the ECS API runtime IAM role created in bootstrap."
  type        = string

  validation {
    condition     = can(regex("^arn:aws:iam::[0-9]{12}:role/.+$", var.task_role_arn))
    error_message = "task_role_arn must be a valid AWS IAM role ARN."
  }
}

# Container Images
variable "ecr_repository_name" {
  description = "Name of the release ECR repository holding api, otel-collector, and fluent-bit images."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9]+([._/-][a-z0-9]+)*$", var.ecr_repository_name))
    error_message = "ecr_repository_name must be a valid ECR repository name."
  }
}

variable "ecr_repository_url" {
  description = "Registry URL of the release ECR repository."
  type        = string

  validation {
    condition     = can(regex("^[0-9]{12}\\.dkr\\.ecr\\.[a-z]{2}(-[a-z]+)+-[0-9]+\\.amazonaws\\.com/[a-z0-9._/-]+$", var.ecr_repository_url))
    error_message = "ecr_repository_url must be a valid AWS ECR repository URL."
  }
}

variable "image_types" {
  description = "Distinct release image types used by the ECR publisher and tag selectors."
  type = object({
    api            = string
    otel_collector = string
    fluent_bit     = string
  })

  validation {
    condition     = length(distinct(values(var.image_types))) == length(var.image_types) && alltrue([for image in values(var.image_types) : can(regex("^[a-z][a-z0-9-]*$", image))])
    error_message = "image_types must be unique lowercase names starting with a letter and containing only letters, digits and hyphens."
  }
}

variable "publish_images_script_path" {
  description = "Absolute path to the ECR image publisher."
  type        = string

  validation {
    condition = (
      abspath(var.publish_images_script_path) == var.publish_images_script_path &&
      can(regex("/infrastructure/script/deploy/[a-z0-9-]+[.]mjs$", var.publish_images_script_path)) &&
      try(fileexists(var.publish_images_script_path), false)
    )
    error_message = "publish_images_script_path must be an absolute path to an existing Node.js module in infrastructure/script."
  }
}

variable "release_sha" {
  description = "40-character lowercase Git commit SHA used to tag and resolve immutable release images."
  type        = string

  validation {
    condition     = can(regex("^[0-9a-f]{40}$", var.release_sha))
    error_message = "release_sha must be a 40-character lowercase hexadecimal Git commit SHA."
  }
}

# Infrastructure Endpoints
variable "api_public_url" {
  description = "Public HTTPS base URL of the API served by CloudFront, injected as API_PUBLIC_URL."
  type        = string

  validation {
    condition     = can(regex("^https://[^\\s/?#]+$", var.api_public_url))
    error_message = "api_public_url must be a valid https:// origin URL without a trailing slash, query string, or fragment."
  }
}

variable "redis_cache_host" {
  description = "Primary endpoint hostname of the Valkey cache store."
  type        = string

  validation {
    condition     = length(trimspace(var.redis_cache_host)) > 0
    error_message = "redis_cache_host must be a non-empty hostname."
  }
}

variable "redis_session_host" {
  description = "Primary endpoint hostname of the Valkey session store."
  type        = string

  validation {
    condition     = length(trimspace(var.redis_session_host)) > 0
    error_message = "redis_session_host must be a non-empty hostname."
  }
}

variable "redis_rate_limit_host" {
  description = "Primary endpoint hostname of the Valkey rate-limit store."
  type        = string

  validation {
    condition     = length(trimspace(var.redis_rate_limit_host)) > 0
    error_message = "redis_rate_limit_host must be a non-empty hostname."
  }
}

variable "storage_bucket" {
  description = "Name of the S3 asset bucket used by the API."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$", var.storage_bucket))
    error_message = "storage_bucket must be a valid S3 bucket name."
  }
}

variable "storage_region" {
  description = "AWS region of the S3 asset bucket used by the API."
  type        = string

  validation {
    condition     = can(regex("^[a-z]{2}(-[a-z]+)+-[0-9]+$", var.storage_region))
    error_message = "storage_region must be a valid AWS region identifier (e.g., eu-north-1)."
  }
}

# Application Runtime
variable "ssm_parameter_arns" {
  description = "Map of logical parameter keys to SSM Parameter Store ARNs sourced from infrastructure/ssm-parameters.json."
  type = object({
    db_runtime_url                 = string
    db_replica_url                 = string
    app_hashing_key                = string
    app_jwt_access_secret          = string
    app_jwt_refresh_secret         = string
    app_jwt_invite_secret          = string
    app_jwt_activation_secret      = string
    app_jwt_upload_secret          = string
    app_jwt_email_confirm_secret   = string
    app_email_api_key              = string
    app_sentry_dsn                 = string
    observability_loki_token       = string
    observability_loki_host        = string
    observability_loki_instance_id = string
    observability_otlp_headers     = string
    observability_otlp_endpoint    = string
  })

  validation {
    condition = alltrue([
      for arn in values(var.ssm_parameter_arns) :
      can(regex("^arn:aws:ssm:[a-z]{2}(-[a-z]+)+-[0-9]+:[0-9]{12}:parameter/.+$", arn))
    ])
    error_message = "Every entry in ssm_parameter_arns must be a valid AWS SSM Parameter Store ARN."
  }
}

variable "otel_collector_address" {
  description = "A loopback OTLP listener with a valid TCP port."
  type        = string

  validation {
    condition     = can(regex("^127[.]0[.]0[.]1:[1-9][0-9]{0,4}$", var.otel_collector_address)) && try(tonumber(split(":", var.otel_collector_address)[1]) <= 65535, false)
    error_message = "otel_collector_address must be a loopback OTLP listener with a valid TCP port."
  }
}

variable "api_env" {
  description = "Non-secret NestJS API environment variables keyed by exact application env names."
  type = object({
    PORT                                  = number
    NODE_ENV                              = string
    SERVICE_NAME                          = string
    DATABASE_POOL_SIZE                    = number
    DATABASE_REPLICA_POOL_SIZE            = number
    DATABASE_CONNECT_TIMEOUT              = number
    DATABASE_STATEMENT_TIMEOUT            = number
    DATABASE_QUERY_TIMEOUT                = number
    DATABASE_IDLE_TIMEOUT                 = number
    DATABASE_MAX_LIFETIME                 = number
    JOB_QUEUE_POOL_SIZE                   = number
    JOB_QUEUE_DLQ_MONITOR_ENABLED         = string
    REDIS_CACHE_PORT                      = number
    REDIS_CACHE_CONNECT_TIMEOUT           = number
    REDIS_CACHE_MAX_RETRIES_PER_REQUEST   = number
    REDIS_CACHE_COMMAND_TIMEOUT           = number
    REDIS_CACHE_KEEP_ALIVE                = number
    REDIS_SESSION_PORT                    = number
    REDIS_SESSION_CONNECT_TIMEOUT         = number
    REDIS_SESSION_MAX_RETRIES_PER_REQUEST = number
    REDIS_SESSION_COMMAND_TIMEOUT         = number
    REDIS_SESSION_KEEP_ALIVE              = number
    REDIS_RATE_LIMIT_PORT                 = number
    REDIS_RATE_LIMIT_CONNECT_TIMEOUT      = number
    REDIS_RATE_LIMIT_COMMAND_TIMEOUT      = number
    REDIS_RATE_LIMIT_KEEP_ALIVE           = number
    SESSION_ABSOLUTE_TTL_ADMIN            = string
    SESSION_ABSOLUTE_TTL_USER             = string
    SESSION_REFRESH_TTL                   = string
    SESSION_ROTATION_GRACE_TTL            = string
    JWT_ACCESS_TTL                        = string
    ADMIN_INVITE_URL                      = string
    INITIAL_ROOT_EMAIL                    = string
    INITIAL_ROOT_NAME                     = string
    USER_ACTIVATION_URL                   = string
    ADMIN_EMAIL_CONFIRM_URL               = string
    USER_EMAIL_CONFIRM_URL                = string
    HEALTH_HEAP_LIMIT_MB                  = number
    HEALTH_RSS_LIMIT_MB                   = number
    STORAGE_CONNECT_TIMEOUT               = number
    STORAGE_REQUEST_TIMEOUT               = number
    EMAIL_FROM_NAME                       = string
    EMAIL_FROM_ADDRESS                    = string
    SENTRY_ENVIRONMENT                    = string
    OTEL_SDK_DISABLED                     = string
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT    = string
    OTEL_EXPORTER_OTLP_METRICS_ENDPOINT   = string
    OTEL_SERVICE_NAME                     = string
    OTEL_RESOURCE_ATTRIBUTES              = string
    OTEL_NODE_RESOURCE_DETECTORS          = string
    OTEL_SEMCONV_STABILITY_OPT_IN         = string
  })

  validation {
    condition = (
      var.api_env.PORT >= 1 && var.api_env.PORT <= 65535 && floor(var.api_env.PORT) == var.api_env.PORT &&
      contains(["development", "test", "staging", "production"], var.api_env.NODE_ENV) &&
      can(regex("^[a-zA-Z0-9][a-zA-Z0-9_-]*$", var.api_env.SERVICE_NAME))
    )
    error_message = "App settings (PORT, NODE_ENV, SERVICE_NAME) must satisfy application contracts."
  }

  validation {
    condition = (
      var.api_env.DATABASE_POOL_SIZE >= 1 && floor(var.api_env.DATABASE_POOL_SIZE) == var.api_env.DATABASE_POOL_SIZE &&
      var.api_env.DATABASE_REPLICA_POOL_SIZE >= 1 && floor(var.api_env.DATABASE_REPLICA_POOL_SIZE) == var.api_env.DATABASE_REPLICA_POOL_SIZE &&
      var.api_env.DATABASE_CONNECT_TIMEOUT > 0 &&
      var.api_env.DATABASE_STATEMENT_TIMEOUT > 0 &&
      var.api_env.DATABASE_QUERY_TIMEOUT > var.api_env.DATABASE_STATEMENT_TIMEOUT &&
      var.api_env.DATABASE_IDLE_TIMEOUT >= 0 &&
      var.api_env.DATABASE_MAX_LIFETIME >= 0 &&
      var.api_env.JOB_QUEUE_POOL_SIZE >= 1 && floor(var.api_env.JOB_QUEUE_POOL_SIZE) == var.api_env.JOB_QUEUE_POOL_SIZE &&
      contains(["true", "false"], var.api_env.JOB_QUEUE_DLQ_MONITOR_ENABLED)
    )
    error_message = "Database and job-queue settings must use positive integer pool sizes, valid timeouts with DATABASE_QUERY_TIMEOUT > DATABASE_STATEMENT_TIMEOUT, and a boolean string for JOB_QUEUE_DLQ_MONITOR_ENABLED."
  }

  validation {
    condition = (
      var.api_env.REDIS_CACHE_PORT >= 1 && var.api_env.REDIS_CACHE_PORT <= 65535 && floor(var.api_env.REDIS_CACHE_PORT) == var.api_env.REDIS_CACHE_PORT &&
      var.api_env.REDIS_CACHE_CONNECT_TIMEOUT > 0 &&
      var.api_env.REDIS_CACHE_MAX_RETRIES_PER_REQUEST >= 0 && floor(var.api_env.REDIS_CACHE_MAX_RETRIES_PER_REQUEST) == var.api_env.REDIS_CACHE_MAX_RETRIES_PER_REQUEST &&
      var.api_env.REDIS_CACHE_COMMAND_TIMEOUT > 0 &&
      var.api_env.REDIS_CACHE_KEEP_ALIVE > 0 &&
      var.api_env.REDIS_SESSION_PORT >= 1 && var.api_env.REDIS_SESSION_PORT <= 65535 && floor(var.api_env.REDIS_SESSION_PORT) == var.api_env.REDIS_SESSION_PORT &&
      var.api_env.REDIS_SESSION_CONNECT_TIMEOUT > 0 &&
      var.api_env.REDIS_SESSION_MAX_RETRIES_PER_REQUEST >= 0 && floor(var.api_env.REDIS_SESSION_MAX_RETRIES_PER_REQUEST) == var.api_env.REDIS_SESSION_MAX_RETRIES_PER_REQUEST &&
      var.api_env.REDIS_SESSION_COMMAND_TIMEOUT > 0 &&
      var.api_env.REDIS_SESSION_KEEP_ALIVE > 0 &&
      var.api_env.REDIS_RATE_LIMIT_PORT >= 1 && var.api_env.REDIS_RATE_LIMIT_PORT <= 65535 && floor(var.api_env.REDIS_RATE_LIMIT_PORT) == var.api_env.REDIS_RATE_LIMIT_PORT &&
      var.api_env.REDIS_RATE_LIMIT_CONNECT_TIMEOUT > 0 &&
      var.api_env.REDIS_RATE_LIMIT_COMMAND_TIMEOUT > 0 &&
      var.api_env.REDIS_RATE_LIMIT_KEEP_ALIVE > 0
    )
    error_message = "Valkey ports must be integers between 1 and 65535, timeouts and keep-alive delays must be positive numbers, and retry counts must be non-negative integers."
  }

  validation {
    condition = (
      can(regex("^[1-9][0-9]*[smhd]$", var.api_env.SESSION_ABSOLUTE_TTL_ADMIN)) &&
      can(regex("^[1-9][0-9]*[smhd]$", var.api_env.SESSION_ABSOLUTE_TTL_USER)) &&
      can(regex("^[1-9][0-9]*[smhd]$", var.api_env.SESSION_REFRESH_TTL)) &&
      can(regex("^(([1-9]|[1-5][0-9]|60)s|1m)$", var.api_env.SESSION_ROTATION_GRACE_TTL)) &&
      can(regex("^[1-9][0-9]*[smhd]$", var.api_env.JWT_ACCESS_TTL)) &&
      can(regex("^https://[^\\s]+$", var.api_env.ADMIN_INVITE_URL)) &&
      can(regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$", trimspace(var.api_env.INITIAL_ROOT_EMAIL))) &&
      length(trimspace(var.api_env.INITIAL_ROOT_NAME)) >= 2 &&
      length(trimspace(var.api_env.INITIAL_ROOT_NAME)) <= 100 &&
      var.api_env.INITIAL_ROOT_NAME == trimspace(var.api_env.INITIAL_ROOT_NAME) &&
      can(regex("^\\p{L}[\\p{L}\\p{M} .’'-]+$", var.api_env.INITIAL_ROOT_NAME)) &&
      can(regex("^https://[^\\s]+$", var.api_env.USER_ACTIVATION_URL)) &&
      can(regex("^https://[^\\s]+$", var.api_env.ADMIN_EMAIL_CONFIRM_URL)) &&
      can(regex("^https://[^\\s]+$", var.api_env.USER_EMAIL_CONFIRM_URL))
    )
    error_message = "Auth and session settings must use valid s/m/h/d durations (grace 1s-60s or 1m), valid https:// frontend URLs, a valid INITIAL_ROOT_EMAIL, and a valid INITIAL_ROOT_NAME."
  }

  validation {
    condition = (
      var.api_env.HEALTH_HEAP_LIMIT_MB > 0 &&
      var.api_env.HEALTH_RSS_LIMIT_MB > 0 &&
      var.api_env.STORAGE_CONNECT_TIMEOUT > 0 &&
      var.api_env.STORAGE_REQUEST_TIMEOUT > 0 &&
      length(trimspace(var.api_env.EMAIL_FROM_NAME)) > 0 &&
      var.api_env.EMAIL_FROM_NAME == trimspace(var.api_env.EMAIL_FROM_NAME) &&
      !can(regex("[\\r\\n<>\"]", var.api_env.EMAIL_FROM_NAME)) &&
      can(regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$", trimspace(var.api_env.EMAIL_FROM_ADDRESS))) &&
      contains(["development", "test", "staging", "production"], var.api_env.SENTRY_ENVIRONMENT)
    )
    error_message = "Health limits, storage settings, EMAIL_FROM_NAME, EMAIL_FROM_ADDRESS, and SENTRY_ENVIRONMENT must satisfy application contracts."
  }

  validation {
    condition = (
      contains(["true", "false"], var.api_env.OTEL_SDK_DISABLED) &&
      can(regex("^https?://[^\\s]+$", var.api_env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT)) &&
      can(regex("^https?://[^\\s]+$", var.api_env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT)) &&
      length(trimspace(var.api_env.OTEL_SERVICE_NAME)) > 0 &&
      can(regex("^[^\\s=,]+=[^,]*(,[^\\s=,]+=[^,]*)*$", var.api_env.OTEL_RESOURCE_ATTRIBUTES)) &&
      var.api_env.OTEL_NODE_RESOURCE_DETECTORS == "env,host,process,serviceinstance" &&
      contains(["http", "http/dup"], var.api_env.OTEL_SEMCONV_STABILITY_OPT_IN)
    )
    error_message = "OpenTelemetry settings must satisfy application contracts."
  }
}
