# Core
variable "account" {
  description = "Target 12-digit AWS account ID."
  type        = string

  validation {
    condition     = can(regex("^[0-9]{12}$", var.account))
    error_message = "account must be a 12-digit AWS account ID."
  }
}

variable "project" {
  description = "Project identifier used in resource naming and default tags."
  type        = string

  validation {
    condition     = length(trimspace(var.project)) > 0
    error_message = "project must be a non-empty string."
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

# Terraform State
variable "tfstate_bucket_name" {
  description = "S3 bucket name for Terraform remote state shared with the Terragrunt backend configuration."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$", var.tfstate_bucket_name))
    error_message = "tfstate_bucket_name must be a valid S3 bucket name (3-63 lowercase alphanumeric, hyphen, or dot characters)."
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

variable "github_environment" {
  description = "GitHub deployment environment name bound to the OIDC subject claim."
  type        = string

  validation {
    condition     = length(trimspace(var.github_environment)) > 0
    error_message = "github_environment must be a non-empty string."
  }
}

# ECS Task Roles
variable "ecs_execution_role_name" {
  description = "Name of the ECS API task execution IAM role shared across layers."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_execution_role_name)) > 0
    error_message = "ecs_execution_role_name must be a non-empty string."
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

variable "ecs_runtime_role_name" {
  description = "Name of the ECS API runtime task IAM role shared across layers."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_runtime_role_name)) > 0
    error_message = "ecs_runtime_role_name must be a non-empty string."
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

# ECS
variable "ecs_cluster_name" {
  description = "Name of the ECS cluster shared across layers."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_cluster_name)) > 0
    error_message = "ecs_cluster_name must be a non-empty string."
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

variable "ecs_migration_task_family" {
  description = "ECS task definition family name for the standalone Migration task."
  type        = string

  validation {
    condition     = can(regex("^[a-zA-Z0-9_-]{1,255}$", var.ecs_migration_task_family))
    error_message = "ecs_migration_task_family must be 1-255 alphanumeric, hyphen, or underscore characters."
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
