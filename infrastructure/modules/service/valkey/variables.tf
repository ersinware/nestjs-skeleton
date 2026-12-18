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

variable "aws_region" {
  description = "AWS region for ElastiCache for Valkey resources."
  type        = string

  validation {
    condition     = can(regex("^[a-z]{2}(-[a-z]+)+-[0-9]+$", var.aws_region))
    error_message = "aws_region must be a valid AWS region identifier (e.g., eu-north-1)."
  }
}

variable "subnet_ids" {
  description = "Three distinct isolated data subnet IDs across Availability Zones for the ElastiCache subnet group."
  type        = list(string)

  validation {
    condition = (
      length(var.subnet_ids) == 3 &&
      length(distinct(var.subnet_ids)) == 3 &&
      alltrue([for id in var.subnet_ids : can(regex("^subnet-[0-9a-f]+$", id))])
    )
    error_message = "subnet_ids must contain exactly three distinct valid AWS subnet IDs."
  }
}

variable "security_group_id" {
  description = "Security group ID controlling ingress to the ElastiCache for Valkey replication groups."
  type        = string

  validation {
    condition     = can(regex("^sg-[0-9a-f]+$", var.security_group_id))
    error_message = "security_group_id must be a valid AWS security group ID."
  }
}

variable "engine_version" {
  description = "Valkey engine version for the ElastiCache replication groups."
  type        = string

  validation {
    condition     = can(regex("^[0-9]+\\.[0-9]+(\\.[0-9]+)?$", var.engine_version))
    error_message = "engine_version must be a valid major.minor or major.minor.patch Valkey version (e.g., 9.1)."
  }
}

variable "parameter_group_family" {
  description = "ElastiCache parameter group family matching the Valkey major version."
  type        = string

  validation {
    condition     = can(regex("^valkey[0-9]+$", var.parameter_group_family))
    error_message = "parameter_group_family must match valkey<major> (e.g., valkey9)."
  }
}

variable "node_type" {
  description = "ElastiCache node type for the Valkey replication group members."
  type        = string

  validation {
    condition     = can(regex("^cache\\.[a-z0-9]+\\.[a-z0-9]+$", var.node_type))
    error_message = "node_type must be a valid ElastiCache node type (e.g., cache.t4g.micro)."
  }
}

variable "port" {
  description = "TCP port on which the ElastiCache for Valkey replication groups accept connections."
  type        = number

  validation {
    condition     = var.port >= 1 && var.port <= 65535 && floor(var.port) == var.port
    error_message = "port must be an integer between 1 and 65535."
  }
}

variable "stores" {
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
    condition     = length(var.stores) > 0
    error_message = "stores must define at least one Valkey replication group."
  }

  validation {
    condition = (
      length(distinct([for store in values(var.stores) : store.id_suffix])) == length(var.stores) &&
      alltrue([
        for store in values(var.stores) :
        length("${var.project}-${var.environment}-${store.id_suffix}") <= 40 &&
        can(regex("^[a-z]([a-z0-9]|-[a-z0-9])+$", "${var.project}-${var.environment}-${store.id_suffix}"))
      ])
    )
    error_message = "Each store's replication group ID (<project>-<environment>-<id_suffix>) must be unique, at most 40 characters, start with a lowercase letter, contain only lowercase alphanumeric characters or single hyphens, and not end with a hyphen."
  }

  validation {
    condition = alltrue([
      for store in values(var.stores) : length(trimspace(store.description)) > 0
    ])
    error_message = "Each store must provide a non-empty description."
  }

  validation {
    condition = alltrue([
      for store in values(var.stores) : contains(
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
      for store in values(var.stores) :
      store.snapshot_retention_limit >= 0 &&
      store.snapshot_retention_limit <= 35 &&
      floor(store.snapshot_retention_limit) == store.snapshot_retention_limit
    ])
    error_message = "Each store snapshot_retention_limit must be an integer between 0 and 35 days."
  }

  validation {
    condition = alltrue([
      for store in values(var.stores) :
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
      for store in values(var.stores) :
      can(regex("^(mon|tue|wed|thu|fri|sat|sun):([01][0-9]|2[0-3]):[0-5][0-9]-(mon|tue|wed|thu|fri|sat|sun):([01][0-9]|2[0-3]):[0-5][0-9]$", store.maintenance_window))
    ])
    error_message = "Each store maintenance_window must use ddd:HH:MM-ddd:HH:MM UTC format (e.g., sun:04:00-sun:05:00)."
  }
}
