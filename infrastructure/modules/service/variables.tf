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
  description = "Project identifier used in resource naming and cross-state discovery."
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

# Cross-Layer Discovery
variable "vpc_name" {
  description = "VPC Name tag shared with foundation for network discovery."
  type        = string

  validation {
    condition     = length(trimspace(var.vpc_name)) > 0
    error_message = "vpc_name must be a non-empty string."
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

variable "valkey_security_group_name" {
  description = "Name of the ElastiCache for Valkey security group shared with foundation."
  type        = string

  validation {
    condition     = length(trimspace(var.valkey_security_group_name)) > 0
    error_message = "valkey_security_group_name must be a non-empty string."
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

# Valkey
variable "valkey_engine_version" {
  description = "Valkey engine version for the ElastiCache replication groups."
  type        = string

  validation {
    condition     = can(regex("^[0-9]+\\.[0-9]+(\\.[0-9]+)?$", var.valkey_engine_version))
    error_message = "valkey_engine_version must be a valid major.minor or major.minor.patch Valkey version (e.g., 9.1)."
  }
}

variable "valkey_parameter_group_family" {
  description = "ElastiCache parameter group family matching the Valkey major version."
  type        = string

  validation {
    condition     = can(regex("^valkey[0-9]+$", var.valkey_parameter_group_family))
    error_message = "valkey_parameter_group_family must match valkey<major> (e.g., valkey9)."
  }
}

variable "valkey_node_type" {
  description = "ElastiCache node type for the Valkey replication group members."
  type        = string

  validation {
    condition     = can(regex("^cache\\.[a-z0-9]+\\.[a-z0-9]+$", var.valkey_node_type))
    error_message = "valkey_node_type must be a valid ElastiCache node type (e.g., cache.t4g.micro)."
  }
}

variable "valkey_port" {
  description = "TCP port on which the ElastiCache for Valkey replication groups accept connections."
  type        = number

  validation {
    condition     = var.valkey_port >= 1 && var.valkey_port <= 65535 && floor(var.valkey_port) == var.valkey_port
    error_message = "valkey_port must be an integer between 1 and 65535."
  }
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

  validation {
    condition     = length(var.valkey_stores) > 0
    error_message = "valkey_stores must define at least one Valkey replication group."
  }

  validation {
    condition = (
      length(distinct([for store in values(var.valkey_stores) : store.id_suffix])) == length(var.valkey_stores) &&
      alltrue([
        for store in values(var.valkey_stores) :
        length("${var.project}-${var.environment}-${store.id_suffix}") <= 40 &&
        can(regex("^[a-z]([a-z0-9]|-[a-z0-9])+$", "${var.project}-${var.environment}-${store.id_suffix}"))
      ])
    )
    error_message = "Each store's replication group ID (<project>-<environment>-<id_suffix>) must be unique, at most 40 characters, start with a lowercase letter, contain only lowercase alphanumeric characters or single hyphens, and not end with a hyphen."
  }

  validation {
    condition = alltrue([
      for store in values(var.valkey_stores) : length(trimspace(store.description)) > 0
    ])
    error_message = "Each store must provide a non-empty description."
  }

  validation {
    condition = alltrue([
      for store in values(var.valkey_stores) : contains(
        [
          "volatile-lru",
          "allkeys-lru",
          "volatile-lfu",
          "allkeys-lfu",
          "volatile-random",
          "allkeys-random",
          "volatile-ttl",
          "noeviction",
        ],
        store.maxmemory_policy
      )
    ])
    error_message = "Each store maxmemory_policy must be a valid Valkey eviction policy."
  }

  validation {
    condition = alltrue([
      for store in values(var.valkey_stores) :
      store.snapshot_retention_limit >= 0 &&
      store.snapshot_retention_limit <= 35 &&
      floor(store.snapshot_retention_limit) == store.snapshot_retention_limit
    ])
    error_message = "Each store snapshot_retention_limit must be an integer between 0 and 35 days."
  }

  validation {
    condition = alltrue([
      for store in values(var.valkey_stores) :
      store.snapshot_retention_limit == 0
      ? store.snapshot_window == null
      : (
        store.snapshot_window != null &&
        can(regex("^([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9]$", store.snapshot_window))
      )
    ])
    error_message = "snapshot_window must be null when snapshot_retention_limit is 0, and must use HH:MM-HH:MM UTC format when snapshot_retention_limit > 0."
  }

  validation {
    condition = alltrue([
      for store in values(var.valkey_stores) :
      can(regex("^(mon|tue|wed|thu|fri|sat|sun):([01][0-9]|2[0-3]):[0-5][0-9]-(mon|tue|wed|thu|fri|sat|sun):([01][0-9]|2[0-3]):[0-5][0-9]$", store.maintenance_window))
    ])
    error_message = "Each store maintenance_window must use ddd:HH:MM-ddd:HH:MM UTC format (e.g., sun:04:00-sun:05:00)."
  }
}

# Storage
variable "asset_cors_allowed_origins" {
  description = "Explicit HTTPS frontend origin allowlist permitted to execute presigned PUT uploads to the asset bucket."
  type        = list(string)

  validation {
    condition     = length(var.asset_cors_allowed_origins) > 0
    error_message = "asset_cors_allowed_origins must contain at least one explicit HTTPS origin."
  }

  validation {
    condition = alltrue([
      for origin in var.asset_cors_allowed_origins :
      can(regex("^https://[^/*?#@\\s]+(:[0-9]{1,5})?$", origin))
    ])
    error_message = "Each entry in asset_cors_allowed_origins must be an explicit https:// origin without wildcards, paths, or a trailing slash."
  }

  validation {
    condition     = length(distinct(var.asset_cors_allowed_origins)) == length(var.asset_cors_allowed_origins)
    error_message = "asset_cors_allowed_origins must not contain duplicate origins."
  }
}

# API
variable "initial_root_email" {
  description = "Email address used to provision the initial root administrator account on API startup."
  type        = string

  validation {
    condition     = can(regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$", trimspace(var.initial_root_email)))
    error_message = "initial_root_email must be a valid email address."
  }
}
