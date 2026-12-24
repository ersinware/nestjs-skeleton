# Core
variable "name_prefix" {
  description = "A project and environment prefix for AWS resource names."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]*[a-z0-9]$", var.name_prefix))
    error_message = "name_prefix must contain lowercase letters, digits or internal hyphens."
  }
}

# Storage
variable "bucket_name" {
  description = "A valid S3 asset bucket name."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$", var.bucket_name))
    error_message = "bucket_name must be a valid S3 asset bucket name."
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
