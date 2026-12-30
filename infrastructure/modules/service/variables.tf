# Core
variable "project" {
  description = "A non-empty project tag for network discovery."
  type        = string

  validation {
    condition     = length(trimspace(var.project)) > 0
    error_message = "project must be a non-empty project tag for network discovery."
  }
}

variable "environment" {
  description = "Target deployment environment name."
  type        = string
}

variable "aws_region" {
  description = "AWS region for service resources, ECR image publishing, and SSM parameter ARNs."
  type        = string
}

variable "name_prefix" {
  description = "Project and environment prefix for AWS resource names."
  type        = string
}

# Network
variable "vpc_name" {
  description = "VPC Name tag shared with foundation for network discovery."
  type        = string

  validation {
    condition     = length(trimspace(var.vpc_name)) > 0
    error_message = "vpc_name must be a non-empty string."
  }
}

variable "subnet_count" {
  description = "Expected number of subnets per tier, one per Availability Zone."
  type        = number

  validation {
    condition     = var.subnet_count >= 1 && floor(var.subnet_count) == var.subnet_count
    error_message = "subnet_count must be a positive integer."
  }
}

variable "alb_subnet_name_prefix" {
  description = "Name tag prefix for Internal ALB subnets shared with foundation."
  type        = string

  validation {
    condition     = length(trimspace(var.alb_subnet_name_prefix)) > 0
    error_message = "alb_subnet_name_prefix must be a non-empty string."
  }
}

variable "ecs_subnet_name_prefix" {
  description = "Name tag prefix for private ECS subnets shared with foundation."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_subnet_name_prefix)) > 0
    error_message = "ecs_subnet_name_prefix must be a non-empty string."
  }
}

variable "data_subnet_name_prefix" {
  description = "Name tag prefix for isolated data subnets shared with foundation."
  type        = string

  validation {
    condition     = length(trimspace(var.data_subnet_name_prefix)) > 0
    error_message = "data_subnet_name_prefix must be a non-empty string."
  }
}

variable "alb_security_group_name" {
  description = "Name of the Internal ALB security group shared with foundation."
  type        = string

  validation {
    condition     = length(trimspace(var.alb_security_group_name)) > 0
    error_message = "alb_security_group_name must be a non-empty string."
  }
}

variable "ecs_api_security_group_name" {
  description = "Name of the ECS API tasks security group shared with foundation."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_api_security_group_name)) > 0
    error_message = "ecs_api_security_group_name must be a non-empty string."
  }
}

variable "valkey_security_group_name" {
  description = "Name of the ElastiCache for Valkey security group shared with foundation."
  type        = string

  validation {
    condition     = length(trimspace(var.valkey_security_group_name)) > 0
    error_message = "valkey_security_group_name must be a non-empty string."
  }
}

variable "valkey_port" {
  description = "Shared TCP port for all Valkey replication groups and the foundation security group rules."
  type        = number
}

# IAM Roles
variable "ecs_execution_role_name" {
  description = "Name of the ECS API task execution IAM role created in bootstrap."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_execution_role_name)) > 0
    error_message = "ecs_execution_role_name must be a non-empty string."
  }
}

variable "ecs_runtime_role_name" {
  description = "Name of the ECS API runtime IAM role created in bootstrap."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_runtime_role_name)) > 0
    error_message = "ecs_runtime_role_name must be a non-empty string."
  }
}

# SSM Parameters
variable "ssm_parameter_arns" {
  description = "Map of logical parameter keys to SSM Parameter Store ARNs sourced from infrastructure/ssm-parameters.json."
  type        = map(string)
}

# ECR
variable "ecr_repository_name" {
  description = "Name of the release ECR repository shared with foundation."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9]+([._/-][a-z0-9]+)*$", var.ecr_repository_name))
    error_message = "ecr_repository_name must be a valid ECR repository name."
  }
}

variable "image_types" {
  description = "Distinct release image types used by the ECR publisher and tag selectors."
  type = object({
    api            = string
    otel_collector = string
    fluent_bit     = string
  })
}

# Valkey
variable "valkey_engine_version" {
  description = "Valkey engine version for the ElastiCache replication groups."
  type        = string
}

variable "valkey_node_type" {
  description = "ElastiCache node type for the Valkey replication group members."
  type        = string
}

variable "valkey_stores" {
  description = "Map of independent Valkey replication groups and their eviction, backup, and maintenance settings."
  type = map(object({
    id_suffix                = string
    description              = string
    maxmemory_policy         = string
    snapshot_retention_limit = number
    snapshot_window          = optional(string)
    maintenance_window       = string
  }))
}

# Storage
variable "assets_bucket_name" {
  description = "Name of the private S3 asset bucket."
  type        = string
}

variable "asset_cors_allowed_origins" {
  description = "Explicit HTTPS frontend origin allowlist permitted to execute presigned PUT uploads to the asset bucket."
  type        = list(string)
}

# Certificates & CDN
variable "viewer_certificate_region" {
  description = "AWS region required for CloudFront viewer certificates."
  type        = string
}

variable "cloudflare_zone_id" {
  description = "Cloudflare Zone ID managing DNS validation and CNAME records for API and asset domains."
  type        = string
}

variable "api_domain" {
  description = "Fully qualified domain name served by the API CloudFront distribution and Internal ALB."
  type        = string
}

variable "assets_domain" {
  description = "Fully qualified domain name served by the assets CloudFront distribution."
  type        = string
}

# ECS
variable "ecs_cluster_name" {
  description = "Name of the ECS cluster shared with foundation."
  type        = string

  validation {
    condition     = can(regex("^[a-zA-Z0-9_-]{1,255}$", var.ecs_cluster_name))
    error_message = "ecs_cluster_name must be 1 to 255 letters, numbers, underscores, or hyphens."
  }
}

variable "ecs_capacity_provider" {
  description = "Capacity provider associated with the ECS cluster and used by the API service."
  type        = string
}

variable "ecs_api_service_name" {
  description = "An ECS API service name with 1-255 letters, digits, hyphens or underscores."
  type        = string
}

variable "ecs_api_task_family" {
  description = "ECS task definition family name for the API service shared with bootstrap."
  type        = string
}

variable "ecs_log_group_prefix" {
  description = "A project-scoped CloudWatch name prefix for ECS log groups."
  type        = string
}

# Container Images
variable "publish_images_script_path" {
  description = "Absolute path to the ECR image publisher."
  type        = string
}

variable "release_sha" {
  description = "40-character lowercase Git commit SHA used to tag and resolve immutable release images."
  type        = string
}

# Application Runtime
variable "otel_collector_address" {
  description = "Loopback listener used by the API OTLP exporters."
  type        = string
}

variable "api_env" {
  description = "Non-secret NestJS API environment variables sourced from api-env.hcl and environment variables, keyed by exact application env names."
  type        = any

  validation {
    condition = try(
      tonumber(var.api_env.REDIS_CACHE_PORT) == var.valkey_port &&
      tonumber(var.api_env.REDIS_SESSION_PORT) == var.valkey_port &&
      tonumber(var.api_env.REDIS_RATE_LIMIT_PORT) == var.valkey_port,
      false,
    )
    error_message = "REDIS_CACHE_PORT, REDIS_SESSION_PORT, and REDIS_RATE_LIMIT_PORT must match valkey_port. Set the shared port in api-env.hcl."
  }
}
