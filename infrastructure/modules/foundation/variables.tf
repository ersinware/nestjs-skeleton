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
  description = "AWS region for foundation resources."
  type        = string

  validation {
    condition     = can(regex("^[a-z]{2}(-[a-z]+)+-[0-9]+$", var.aws_region))
    error_message = "aws_region must be a valid AWS region identifier (e.g., eu-north-1)."
  }
}

# Network
variable "vpc_name" {
  description = "VPC Name tag shared across layers."
  type        = string

  validation {
    condition     = length(trimspace(var.vpc_name)) > 0
    error_message = "vpc_name must be a non-empty string."
  }
}

variable "vpc_cidr" {
  description = "IPv4 CIDR block for the VPC."
  type        = string

  validation {
    condition     = can(cidrnetmask(var.vpc_cidr)) && can(cidrhost(var.vpc_cidr, 2)) && can(regex("/(1[6-9]|2[0-8])$", var.vpc_cidr))
    error_message = "vpc_cidr must be a valid IPv4 CIDR block with a prefix length between /16 and /28."
  }
}

variable "availability_zones" {
  description = "Three distinct AWS Availability Zones within aws_region for the 3-AZ network topology."
  type        = list(string)

  validation {
    condition = (
      length(var.availability_zones) == 3 &&
      length(distinct(var.availability_zones)) == 3 &&
      alltrue([
        for az in var.availability_zones :
        startswith(az, var.aws_region) &&
        length(az) == length(var.aws_region) + 1 &&
        can(regex("^[a-z]$", substr(az, length(var.aws_region), 1)))
      ])
    )
    error_message = "availability_zones must contain 3 distinct Availability Zones in aws_region (e.g., [\"eu-north-1a\", \"eu-north-1b\", \"eu-north-1c\"])."
  }
}

variable "alb_subnet_cidrs" {
  description = "Three distinct IPv4 CIDR blocks for the Internal ALB subnets, aligned with availability_zones."
  type        = list(string)

  validation {
    condition = (
      length(var.alb_subnet_cidrs) == 3 &&
      length(distinct(var.alb_subnet_cidrs)) == 3 &&
      alltrue([for cidr in var.alb_subnet_cidrs : can(cidrnetmask(cidr))])
    )
    error_message = "alb_subnet_cidrs must contain 3 distinct valid IPv4 CIDR blocks."
  }
}

variable "ecs_subnet_cidrs" {
  description = "Three distinct IPv4 CIDR blocks for the Private ECS subnets, aligned with availability_zones."
  type        = list(string)

  validation {
    condition = (
      length(var.ecs_subnet_cidrs) == 3 &&
      length(distinct(var.ecs_subnet_cidrs)) == 3 &&
      alltrue([for cidr in var.ecs_subnet_cidrs : can(cidrnetmask(cidr))])
    )
    error_message = "ecs_subnet_cidrs must contain 3 distinct valid IPv4 CIDR blocks."
  }
}

variable "data_subnet_name_prefix" {
  description = "Name tag prefix for isolated data subnets shared across layers."
  type        = string

  validation {
    condition     = length(trimspace(var.data_subnet_name_prefix)) > 0
    error_message = "data_subnet_name_prefix must be a non-empty string."
  }
}

variable "data_subnet_cidrs" {
  description = "Three distinct IPv4 CIDR blocks for the Isolated Data subnets, aligned with availability_zones."
  type        = list(string)

  validation {
    condition = (
      length(var.data_subnet_cidrs) == 3 &&
      length(distinct(var.data_subnet_cidrs)) == 3 &&
      alltrue([for cidr in var.data_subnet_cidrs : can(cidrnetmask(cidr))])
    )
    error_message = "data_subnet_cidrs must contain 3 distinct valid IPv4 CIDR blocks."
  }
}

variable "valkey_security_group_name" {
  description = "Name of the ElastiCache for Valkey security group shared across layers."
  type        = string

  validation {
    condition     = length(trimspace(var.valkey_security_group_name)) > 0
    error_message = "valkey_security_group_name must be a non-empty string."
  }
}

variable "app_port" {
  description = "TCP port on which the ECS API containers listen for traffic from the Internal ALB."
  type        = number

  validation {
    condition     = var.app_port >= 1 && var.app_port <= 65535 && floor(var.app_port) == var.app_port
    error_message = "app_port must be an integer between 1 and 65535."
  }
}

variable "postgres_port" {
  description = "TCP port used by the PostgreSQL cluster."
  type        = number

  validation {
    condition     = var.postgres_port >= 1 && var.postgres_port <= 65535 && floor(var.postgres_port) == var.postgres_port
    error_message = "postgres_port must be an integer between 1 and 65535."
  }
}

variable "valkey_port" {
  description = "TCP port used by the ElastiCache for Valkey clusters."
  type        = number

  validation {
    condition     = var.valkey_port >= 1 && var.valkey_port <= 65535 && floor(var.valkey_port) == var.valkey_port
    error_message = "valkey_port must be an integer between 1 and 65535."
  }
}

# Secrets & IAM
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

# ECR
variable "ecr_untagged_retention_days" {
  description = "Number of days to retain untagged ECR images before expiration."
  type        = number

  validation {
    condition     = var.ecr_untagged_retention_days >= 1 && floor(var.ecr_untagged_retention_days) == var.ecr_untagged_retention_days
    error_message = "ecr_untagged_retention_days must be an integer greater than or equal to 1."
  }
}

variable "ecr_retained_images_per_type" {
  description = "Number of tagged release images to retain per image type prefix (active plus rollback history)."
  type        = number

  validation {
    condition     = var.ecr_retained_images_per_type >= 4 && floor(var.ecr_retained_images_per_type) == var.ecr_retained_images_per_type
    error_message = "ecr_retained_images_per_type must be an integer greater than or equal to 4."
  }
}

# Budget
variable "alert_email" {
  description = "Operator email address for AWS Budgets and Cost Anomaly Detection notifications."
  type        = string

  validation {
    condition     = can(regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$", trimspace(var.alert_email)))
    error_message = "alert_email must be a valid email address."
  }
}

variable "monthly_budget_limit_usd" {
  description = "Monthly AWS cost budget limit in USD."
  type        = number

  validation {
    condition     = var.monthly_budget_limit_usd > 0
    error_message = "monthly_budget_limit_usd must be a positive number."
  }
}

variable "cost_anomaly_threshold_usd" {
  description = "Absolute USD impact threshold that triggers an immediate Cost Anomaly Detection alert."
  type        = number

  validation {
    condition     = var.cost_anomaly_threshold_usd > 0
    error_message = "cost_anomaly_threshold_usd must be a positive number."
  }
}

# RDS PostgreSQL
variable "db_engine_version" {
  description = "PostgreSQL engine version for the Multi-AZ DB Cluster."
  type        = string

  validation {
    condition     = can(regex("^[0-9]+\\.[0-9]+$", var.db_engine_version))
    error_message = "db_engine_version must be a major.minor PostgreSQL version (e.g., 18.7)."
  }
}

variable "db_parameter_group_family" {
  description = "DB cluster parameter group family matching the PostgreSQL major version."
  type        = string

  validation {
    condition     = can(regex("^postgres[0-9]+$", var.db_parameter_group_family))
    error_message = "db_parameter_group_family must match postgres<major> (e.g., postgres18)."
  }
}

variable "db_instance_class" {
  description = "DB cluster instance class for the Multi-AZ DB Cluster members."
  type        = string

  validation {
    condition     = can(regex("^db\\.[a-z0-9]+\\.[a-z0-9]+$", var.db_instance_class))
    error_message = "db_instance_class must be a valid RDS DB instance class (e.g., db.c6gd.medium)."
  }
}

variable "db_allocated_storage" {
  description = "Allocated gp3 storage in GiB for the Multi-AZ DB Cluster."
  type        = number

  validation {
    condition     = var.db_allocated_storage >= 20 && var.db_allocated_storage <= 65536 && floor(var.db_allocated_storage) == var.db_allocated_storage
    error_message = "db_allocated_storage must be an integer between 20 and 65536 GiB."
  }
}

variable "db_name" {
  description = "Initial application database name created on the RDS PostgreSQL cluster."
  type        = string

  validation {
    condition     = can(regex("^[a-z][a-z0-9_]{0,62}$", var.db_name))
    error_message = "db_name must start with a lowercase letter and contain only lowercase alphanumeric characters or underscores (max 63 chars)."
  }
}

variable "db_master_username" {
  description = "Master username for the RDS PostgreSQL cluster."
  type        = string

  validation {
    condition = (
      can(regex("^[a-z][a-z0-9_]{0,62}$", var.db_master_username)) &&
      !contains(["admin", "rdsadmin", "root", "postgres"], var.db_master_username)
    )
    error_message = "db_master_username must be a lowercase PostgreSQL identifier and must not use reserved names (admin, rdsadmin, root, postgres)."
  }
}

variable "db_master_password_wo_version" {
  description = "Monotonic write-only password version incremented to trigger a master password update."
  type        = number

  validation {
    condition     = var.db_master_password_wo_version >= 1 && floor(var.db_master_password_wo_version) == var.db_master_password_wo_version
    error_message = "db_master_password_wo_version must be an integer greater than or equal to 1."
  }
}

variable "db_backup_retention_period" {
  description = "Number of days to retain automated backups for point-in-time recovery."
  type        = number

  validation {
    condition     = var.db_backup_retention_period >= 1 && var.db_backup_retention_period <= 35 && floor(var.db_backup_retention_period) == var.db_backup_retention_period
    error_message = "db_backup_retention_period must be an integer between 1 and 35 days."
  }
}

variable "db_preferred_backup_window" {
  description = "Daily UTC time range during which automated backups are created (HH:MM-HH:MM)."
  type        = string

  validation {
    condition     = can(regex("^([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9]$", var.db_preferred_backup_window))
    error_message = "db_preferred_backup_window must use HH:MM-HH:MM UTC format (e.g., 01:00-01:30)."
  }
}

variable "db_preferred_maintenance_window" {
  description = "Weekly UTC time range during which maintenance may occur (ddd:HH:MM-ddd:HH:MM)."
  type        = string

  validation {
    condition     = can(regex("^(mon|tue|wed|thu|fri|sat|sun):([01][0-9]|2[0-3]):[0-5][0-9]-(mon|tue|wed|thu|fri|sat|sun):([01][0-9]|2[0-3]):[0-5][0-9]$", var.db_preferred_maintenance_window))
    error_message = "db_preferred_maintenance_window must use ddd:HH:MM-ddd:HH:MM UTC format (e.g., sun:03:00-sun:04:00)."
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

variable "ecs_migration_role_name" {
  description = "Name of the ECS Migration task IAM role created in bootstrap."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_migration_role_name)) > 0
    error_message = "ecs_migration_role_name must be a non-empty string."
  }
}

variable "publish_images_script_path" {
  description = "Absolute path to infrastructure/script/publish-ecr-images.mjs."
  type        = string

  validation {
    condition     = startswith(var.publish_images_script_path, "/") && endswith(var.publish_images_script_path, "/publish-ecr-images.mjs")
    error_message = "publish_images_script_path must be an absolute path ending with /publish-ecr-images.mjs."
  }
}

variable "release_sha" {
  description = "40-character lowercase Git commit SHA used to tag and resolve immutable release images."
  type        = string

  validation {
    condition     = can(regex("^[0-9a-f]{40}$", var.release_sha))
    error_message = "release_sha must be a 40-character lowercase hexadecimal Git commit SHA."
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
