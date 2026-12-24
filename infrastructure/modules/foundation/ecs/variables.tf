# Core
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

variable "capacity_provider" {
  description = "Capacity provider associated with the ECS cluster and used by the API service."
  type        = string

  validation {
    condition     = contains(["FARGATE", "FARGATE_SPOT"], var.capacity_provider)
    error_message = "capacity_provider must be a Fargate capacity provider."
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

# Migration Task
variable "migration_task_family" {
  description = "ECS task definition family name for the standalone Migration task."
  type        = string

  validation {
    condition     = can(regex("^[a-zA-Z0-9_-]{1,255}$", var.migration_task_family))
    error_message = "migration_task_family must be 1-255 alphanumeric, hyphen, or underscore characters."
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

variable "otel_service_name" {
  description = "Service name used as OTEL_SERVICE_NAME for Fluent Bit log labels."
  type        = string

  validation {
    condition     = length(trimspace(var.otel_service_name)) > 0
    error_message = "otel_service_name must be a non-empty string."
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

variable "image_types" {
  description = "Distinct release image types used by the ECR publisher and tag selectors."
  type = object({
    migration  = string
    fluent_bit = string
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
      can(regex("/infrastructure/script/[a-z0-9-]+[.]mjs$", var.publish_images_script_path)) &&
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

# Migration Secrets
variable "ssm_parameter_arns" {
  description = "SSM parameters used by the migration task and its log router."
  type = object({
    db_migration_url               = string
    observability_loki_token       = string
    observability_loki_host        = string
    observability_loki_instance_id = string
  })

  validation {
    condition = alltrue([
      for arn in values(var.ssm_parameter_arns) :
      can(regex("^arn:aws:ssm:[a-z]{2}(-[a-z]+)+-[0-9]+:[0-9]{12}:parameter/.+$", arn))
    ])
    error_message = "Every entry in ssm_parameter_arns must be a valid AWS SSM Parameter Store ARN."
  }
}
