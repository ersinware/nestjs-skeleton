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
  description = "AWS region for RDS PostgreSQL resources."
  type        = string

  validation {
    condition     = can(regex("^[a-z]{2}(-[a-z]+)+-[0-9]+$", var.aws_region))
    error_message = "aws_region must be a valid AWS region identifier (e.g., eu-north-1)."
  }
}

variable "subnet_ids" {
  description = "Isolated data subnet IDs across at least three Availability Zones for the DB subnet group."
  type        = list(string)

  validation {
    condition     = length(var.subnet_ids) >= 3 && alltrue([for id in var.subnet_ids : can(regex("^subnet-[0-9a-f]+$", id))])
    error_message = "subnet_ids must contain at least three valid AWS subnet IDs."
  }
}

variable "security_group_id" {
  description = "Security group ID controlling ingress to the RDS PostgreSQL cluster."
  type        = string

  validation {
    condition     = can(regex("^sg-[0-9a-f]+$", var.security_group_id))
    error_message = "security_group_id must be a valid AWS security group ID."
  }
}

variable "master_password_ssm_arn" {
  description = "SSM Parameter Store ARN holding the RDS master password (consumed via ephemeral reference)."
  type        = string

  validation {
    condition     = can(regex("^arn:aws:ssm:[a-z]{2}(-[a-z]+)+-[0-9]+:[0-9]{12}:parameter/.+$", var.master_password_ssm_arn))
    error_message = "master_password_ssm_arn must be a valid AWS SSM parameter ARN."
  }
}

variable "port" {
  description = "TCP port on which the RDS PostgreSQL cluster accepts connections."
  type        = number

  validation {
    condition     = var.port >= 1 && var.port <= 65535 && floor(var.port) == var.port
    error_message = "port must be an integer between 1 and 65535."
  }
}

variable "engine_version" {
  description = "PostgreSQL engine version for the Multi-AZ DB Cluster."
  type        = string

  validation {
    condition     = can(regex("^[0-9]+\\.[0-9]+$", var.engine_version))
    error_message = "engine_version must be a major.minor PostgreSQL version (e.g., 18.7)."
  }
}

variable "parameter_group_family" {
  description = "DB cluster parameter group family matching the PostgreSQL major version."
  type        = string

  validation {
    condition     = can(regex("^postgres[0-9]+$", var.parameter_group_family))
    error_message = "parameter_group_family must match postgres<major> (e.g., postgres18)."
  }
}

variable "instance_class" {
  description = "DB cluster instance class for the Multi-AZ DB Cluster members."
  type        = string

  validation {
    condition     = can(regex("^db\\.[a-z0-9]+\\.[a-z0-9]+$", var.instance_class))
    error_message = "instance_class must be a valid RDS DB instance class (e.g., db.c6gd.medium)."
  }
}

variable "allocated_storage" {
  description = "Allocated gp3 storage in GiB for the Multi-AZ DB Cluster."
  type        = number

  validation {
    condition     = var.allocated_storage >= 20 && var.allocated_storage <= 65536 && floor(var.allocated_storage) == var.allocated_storage
    error_message = "allocated_storage must be an integer between 20 and 65536 GiB."
  }
}

variable "database_name" {
  description = "Initial application database name created on the cluster."
  type        = string

  validation {
    condition     = can(regex("^[a-z][a-z0-9_]{0,62}$", var.database_name))
    error_message = "database_name must start with a lowercase letter and contain only lowercase alphanumeric characters or underscores (max 63 chars)."
  }
}

variable "master_username" {
  description = "Master username for the RDS PostgreSQL cluster."
  type        = string

  validation {
    condition = (
      can(regex("^[a-z][a-z0-9_]{0,62}$", var.master_username)) &&
      !contains(["admin", "rdsadmin", "root", "postgres"], var.master_username)
    )
    error_message = "master_username must be a lowercase PostgreSQL identifier and must not use reserved names (admin, rdsadmin, root, postgres)."
  }
}

variable "master_password_wo_version" {
  description = "Monotonic write-only password version incremented to trigger a master password update."
  type        = number

  validation {
    condition     = var.master_password_wo_version >= 1 && floor(var.master_password_wo_version) == var.master_password_wo_version
    error_message = "master_password_wo_version must be an integer greater than or equal to 1."
  }
}

variable "backup_retention_period" {
  description = "Number of days to retain automated backups for point-in-time recovery."
  type        = number

  validation {
    condition     = var.backup_retention_period >= 1 && var.backup_retention_period <= 35 && floor(var.backup_retention_period) == var.backup_retention_period
    error_message = "backup_retention_period must be an integer between 1 and 35 days."
  }
}

variable "preferred_backup_window" {
  description = "Daily UTC time range during which automated backups are created (HH:MM-HH:MM)."
  type        = string

  validation {
    condition     = can(regex("^([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9]$", var.preferred_backup_window))
    error_message = "preferred_backup_window must use HH:MM-HH:MM UTC format (e.g., 01:00-01:30)."
  }
}

variable "preferred_maintenance_window" {
  description = "Weekly UTC time range during which maintenance may occur (ddd:HH:MM-ddd:HH:MM)."
  type        = string

  validation {
    condition     = can(regex("^(mon|tue|wed|thu|fri|sat|sun):([01][0-9]|2[0-3]):[0-5][0-9]-(mon|tue|wed|thu|fri|sat|sun):([01][0-9]|2[0-3]):[0-5][0-9]$", var.preferred_maintenance_window))
    error_message = "preferred_maintenance_window must use ddd:HH:MM-ddd:HH:MM UTC format (e.g., sun:03:00-sun:04:00)."
  }
}
