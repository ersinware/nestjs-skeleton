# Core
variable "account" {
  description = "Target 12-digit AWS account ID."
  type        = string

  validation {
    condition     = can(regex("^[0-9]{12}$", var.account))
    error_message = "account must be a 12-digit AWS account ID."
  }
}

variable "environment" {
  description = "Target deployment environment name."
  type        = string

  validation {
    condition     = length(trimspace(var.environment)) > 0
    error_message = "environment must be a non-empty string."
  }
}

variable "aws_region" {
  description = "AWS region for bootstrap resources."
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

# Terraform State
variable "tfstate_bucket_name" {
  description = "S3 bucket name for Terraform remote state shared with the Terragrunt backend configuration."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$", var.tfstate_bucket_name))
    error_message = "tfstate_bucket_name must be a valid S3 bucket name (3-63 lowercase alphanumeric, hyphen, or dot characters)."
  }
}

variable "service_state_prefix" {
  description = "A single S3 key prefix for the service state and its lock file."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]*$", var.service_state_prefix))
    error_message = "service_state_prefix must be a single S3 key prefix for the service state and its lock file."
  }
}

# GitHub OIDC
variable "github_repository" {
  description = "GitHub repository allowed to assume OIDC roles (owner/repo)."
  type        = string

  validation {
    condition     = can(regex("^[^/]+/[^/]+$", var.github_repository))
    error_message = "github_repository must be in owner/repo format."
  }
}

# IAM Roles
variable "ecs_db_bootstrap_execution_role_name" {
  description = "Name of the operator-only ECS DB bootstrap task execution IAM role shared across layers."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_db_bootstrap_execution_role_name)) > 0
    error_message = "ecs_db_bootstrap_execution_role_name must be a non-empty string."
  }
}

variable "ecs_migration_execution_role_name" {
  description = "Name of the ECS Migration task execution IAM role shared across layers."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_migration_execution_role_name)) > 0
    error_message = "ecs_migration_execution_role_name must be a non-empty string."
  }
}

variable "ecs_execution_role_name" {
  description = "Name of the ECS API task execution IAM role shared across layers."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_execution_role_name)) > 0
    error_message = "ecs_execution_role_name must be a non-empty string."
  }
}

variable "ecs_migration_role_name" {
  description = "Name of the ECS Migration task IAM role shared across layers."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_migration_role_name)) > 0
    error_message = "ecs_migration_role_name must be a non-empty string."
  }
}

variable "ecs_runtime_role_name" {
  description = "Name of the ECS API runtime task IAM role shared across layers."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_runtime_role_name)) > 0
    error_message = "ecs_runtime_role_name must be a non-empty string."
  }
}

# CloudShell Operator
variable "cloudshell_operator_role_name" {
  description = "Name of the CloudShell operator IAM role shared across layers."
  type        = string

  validation {
    condition     = length(trimspace(var.cloudshell_operator_role_name)) > 0
    error_message = "cloudshell_operator_role_name must be a non-empty string."
  }
}

variable "cloudshell_operator_principal_arns" {
  description = "IAM/SSO principal ARNs in the account allowed to assume the CloudShell operator role."
  type        = list(string)

  validation {
    condition     = length(var.cloudshell_operator_principal_arns) > 0 && alltrue([for arn in var.cloudshell_operator_principal_arns : can(regex("^arn:aws:iam::[0-9]{12}:", arn))])
    error_message = "At least one valid IAM/SSO principal ARN (arn:aws:iam::<account_id>:...) must be provided."
  }
}

# Storage
variable "assets_bucket_name" {
  description = "A valid S3 asset bucket name."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$", var.assets_bucket_name))
    error_message = "assets_bucket_name must be a valid S3 asset bucket name."
  }
}

# Certificates & CDN
variable "viewer_certificate_region" {
  description = "AWS region required for CloudFront viewer certificates."
  type        = string

  validation {
    condition     = can(regex("^[a-z]{2}(-[a-z]+)+-[0-9]+$", var.viewer_certificate_region))
    error_message = "viewer_certificate_region must be a valid AWS region identifier."
  }
}

# ECS
variable "ecs_cluster_name" {
  description = "Name of the ECS cluster shared across layers."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_cluster_name)) > 0
    error_message = "ecs_cluster_name must be a non-empty string."
  }
}

variable "ecs_migration_task_family" {
  description = "ECS task definition family name for the standalone Migration task."
  type        = string

  validation {
    condition     = can(regex("^[a-zA-Z0-9_-]{1,255}$", var.ecs_migration_task_family))
    error_message = "ecs_migration_task_family must be 1-255 alphanumeric, hyphen, or underscore characters."
  }
}

variable "ecs_api_task_family" {
  description = "ECS task definition family name for the API service."
  type        = string

  validation {
    condition     = can(regex("^[a-zA-Z0-9_-]{1,255}$", var.ecs_api_task_family))
    error_message = "ecs_api_task_family must be 1-255 alphanumeric, hyphen, or underscore characters."
  }
}

variable "ecs_api_service_name" {
  description = "An ECS API service name with 1-255 letters, digits, hyphens or underscores."
  type        = string

  validation {
    condition     = can(regex("^[a-zA-Z0-9_-]{1,255}$", var.ecs_api_service_name))
    error_message = "ecs_api_service_name must be an ECS API service name with 1-255 letters, digits, hyphens or underscores."
  }
}

variable "ecs_log_group_prefix" {
  description = "A project-scoped CloudWatch name prefix for ECS log groups."
  type        = string

  validation {
    condition     = can(regex("^/[-a-zA-Z0-9_.#/]+-$", var.ecs_log_group_prefix))
    error_message = "ecs_log_group_prefix must be a project-scoped CloudWatch name prefix for ECS log groups."
  }
}

# Grafana Cloud
variable "grafana_aws_account_id" {
  description = "Grafana Cloud AWS account ID for CloudWatch integration trust policy."
  type        = string

  validation {
    condition     = can(regex("^[0-9]{12}$", var.grafana_aws_account_id))
    error_message = "grafana_aws_account_id must be a 12-digit AWS account ID."
  }
}

variable "grafana_external_id" {
  description = "Grafana Cloud ExternalId for CloudWatch integration trust policy."
  type        = string
  sensitive   = true

  validation {
    condition     = length(trimspace(var.grafana_external_id)) > 0
    error_message = "grafana_external_id must be a non-empty string."
  }
}
