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
  description = "Project identifier used in resource naming and SSM parameter paths."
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
  description = "AWS region for SSM Parameter Store ARNs."
  type        = string

  validation {
    condition     = can(regex("^[a-z]{2}(-[a-z]+)+-[0-9]+$", var.aws_region))
    error_message = "aws_region must be a valid AWS region identifier (e.g., eu-north-1)."
  }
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

variable "ecs_migration_execution_role_name" {
  description = "Name of the ECS Migration task execution IAM role created in bootstrap."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_migration_execution_role_name)) > 0
    error_message = "ecs_migration_execution_role_name must be a non-empty string."
  }
}

variable "cloudshell_operator_role_name" {
  description = "Name of the CloudShell operator IAM role created in bootstrap."
  type        = string

  validation {
    condition     = length(trimspace(var.cloudshell_operator_role_name)) > 0
    error_message = "cloudshell_operator_role_name must be a non-empty string."
  }
}
