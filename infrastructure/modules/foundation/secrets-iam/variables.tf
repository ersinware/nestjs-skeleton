# Core
variable "name_prefix" {
  description = "A project and environment prefix for AWS resource names."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]*[a-z0-9]$", var.name_prefix))
    error_message = "name_prefix must contain lowercase letters, digits or internal hyphens."
  }
}

# IAM Roles
variable "ecs_db_bootstrap_execution_role_name" {
  description = "Name of the operator-only ECS DB bootstrap task execution IAM role created in bootstrap."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_db_bootstrap_execution_role_name)) > 0
    error_message = "ecs_db_bootstrap_execution_role_name must be a non-empty string."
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

variable "ecs_execution_role_name" {
  description = "Name of the ECS API task execution IAM role created in bootstrap."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_execution_role_name)) > 0
    error_message = "ecs_execution_role_name must be a non-empty string."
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

# SSM Parameters
variable "ssm_parameter_arns" {
  description = "Map of logical parameter keys to SSM Parameter Store ARNs sourced from infrastructure/ssm-parameters.json."
  type = object({
    db_master_password             = string
    db_migration_url               = string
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
