# Core
variable "otel_service_name" {
  description = "Service name used as OTEL_SERVICE_NAME for Fluent Bit log labels."
  type        = string

  validation {
    condition     = length(trimspace(var.otel_service_name)) > 0
    error_message = "otel_service_name must be a non-empty string."
  }
}

variable "environment" {
  description = "Target deployment environment name used as DEPLOYMENT_ENVIRONMENT_NAME for Fluent Bit log labels."
  type        = string

  validation {
    condition     = length(trimspace(var.environment)) > 0
    error_message = "environment must be a non-empty string."
  }
}

variable "aws_region" {
  description = "AWS region used when publishing and resolving ECR release images."
  type        = string

  validation {
    condition     = can(regex("^[a-z]{2}(-[a-z]+)+-[0-9]+$", var.aws_region))
    error_message = "aws_region must be a valid AWS region identifier (e.g., eu-north-1)."
  }
}

# Cluster
variable "cluster_name" {
  description = "Name of the ECS cluster shared across layers."
  type        = string

  validation {
    condition     = length(trimspace(var.cluster_name)) > 0
    error_message = "cluster_name must be a non-empty string."
  }
}

# IAM Roles
variable "migration_execution_role_name" {
  description = "Name of the ECS Migration task execution IAM role created in bootstrap."
  type        = string

  validation {
    condition     = length(trimspace(var.migration_execution_role_name)) > 0
    error_message = "migration_execution_role_name must be a non-empty string."
  }
}

variable "migration_task_role_name" {
  description = "Name of the ECS Migration task IAM role created in bootstrap."
  type        = string

  validation {
    condition     = length(trimspace(var.migration_task_role_name)) > 0
    error_message = "migration_task_role_name must be a non-empty string."
  }
}

# Container Images
variable "ecr_repository_name" {
  description = "Name of the release ECR repository holding migration and fluent-bit images."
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

variable "publish_images_script_path" {
  description = "Absolute path to infrastructure/script/publish-ecr-images.mjs."
  type        = string

  validation {
    condition     = startswith(var.publish_images_script_path, "/") && endswith(var.publish_images_script_path, "/publish-ecr-images.mjs")
    error_message = "publish_images_script_path must be an absolute path ending with /publish-ecr-images.mjs."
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

# Migration Task
variable "migration_task_family" {
  description = "ECS task definition family name for the standalone Migration task."
  type        = string

  validation {
    condition     = can(regex("^[a-zA-Z0-9_-]{1,255}$", var.migration_task_family))
    error_message = "migration_task_family must be 1-255 alphanumeric, hyphen, or underscore characters."
  }
}

variable "migration_db_url_ssm_arn" {
  description = "SSM Parameter Store ARN for the app_migration PostgreSQL writer URL."
  type        = string

  validation {
    condition     = can(regex("^arn:aws:ssm:[a-z]{2}(-[a-z]+)+-[0-9]+:[0-9]{12}:parameter/.+$", var.migration_db_url_ssm_arn))
    error_message = "migration_db_url_ssm_arn must be a valid AWS SSM parameter ARN."
  }
}

variable "loki_host_ssm_arn" {
  description = "SSM Parameter Store ARN for the Grafana Cloud Loki hostname."
  type        = string

  validation {
    condition     = can(regex("^arn:aws:ssm:[a-z]{2}(-[a-z]+)+-[0-9]+:[0-9]{12}:parameter/.+$", var.loki_host_ssm_arn))
    error_message = "loki_host_ssm_arn must be a valid AWS SSM parameter ARN."
  }
}

variable "loki_instance_id_ssm_arn" {
  description = "SSM Parameter Store ARN for the Grafana Cloud Loki instance ID."
  type        = string

  validation {
    condition     = can(regex("^arn:aws:ssm:[a-z]{2}(-[a-z]+)+-[0-9]+:[0-9]{12}:parameter/.+$", var.loki_instance_id_ssm_arn))
    error_message = "loki_instance_id_ssm_arn must be a valid AWS SSM parameter ARN."
  }
}

variable "loki_token_ssm_arn" {
  description = "SSM Parameter Store ARN for the Grafana Cloud Loki write token."
  type        = string

  validation {
    condition     = can(regex("^arn:aws:ssm:[a-z]{2}(-[a-z]+)+-[0-9]+:[0-9]{12}:parameter/.+$", var.loki_token_ssm_arn))
    error_message = "loki_token_ssm_arn must be a valid AWS SSM parameter ARN."
  }
}
