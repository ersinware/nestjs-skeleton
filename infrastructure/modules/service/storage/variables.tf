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
  description = "Project identifier used in resource naming."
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

# Access & CORS
variable "ecs_runtime_role_name" {
  description = "Name of the ECS API runtime IAM role to attach the asset bucket policy to."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_runtime_role_name)) > 0
    error_message = "ecs_runtime_role_name must be a non-empty string."
  }
}

variable "cors_allowed_origins" {
  description = "Explicit HTTPS frontend origin allowlist permitted to execute presigned PUT uploads."
  type        = list(string)

  validation {
    condition     = length(var.cors_allowed_origins) > 0
    error_message = "cors_allowed_origins must contain at least one explicit HTTPS origin."
  }

  validation {
    condition = alltrue([
      for origin in var.cors_allowed_origins :
      can(regex("^https://[^/*?#@\\s]+(:[0-9]{1,5})?$", origin))
    ])
    error_message = "Each entry in cors_allowed_origins must be an explicit https:// origin without wildcards, paths, or a trailing slash."
  }

  validation {
    condition     = length(distinct(var.cors_allowed_origins)) == length(var.cors_allowed_origins)
    error_message = "cors_allowed_origins must not contain duplicate origins."
  }
}
