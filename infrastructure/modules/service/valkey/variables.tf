# Core
variable "name_prefix" {
  description = "A project and environment prefix for AWS resource names."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]*[a-z0-9]$", var.name_prefix))
    error_message = "name_prefix must contain lowercase letters, digits or internal hyphens."
  }
}

# Network
variable "subnet_ids" {
  description = "Distinct isolated data subnet IDs across Availability Zones for the ElastiCache subnet group."
  type        = list(string)

  validation {
    condition = (
      length(var.subnet_ids) > 0 &&
      length(distinct(var.subnet_ids)) == length(var.subnet_ids) &&
      alltrue([for id in var.subnet_ids : can(regex("^subnet-[0-9a-f]+$", id))])
    )
    error_message = "subnet_ids must contain distinct valid AWS subnet IDs."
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

# Engine & Sizing
variable "engine_version" {
  description = "Valkey engine version for the ElastiCache replication groups."
  type        = string

  validation {
    condition     = can(regex("^[0-9]+\\.[0-9]+(\\.[0-9]+)?$", var.engine_version))
    error_message = "engine_version must be a valid major.minor or major.minor.patch Valkey version (e.g., 9.1)."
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

# Stores
variable "port" {
  description = "TCP port shared by all Valkey replication groups."
  type        = number
  nullable    = false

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
    condition     = length(distinct([for store in values(var.stores) : store.id_suffix])) == length(var.stores)
    error_message = "Each store must have a unique id_suffix."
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
