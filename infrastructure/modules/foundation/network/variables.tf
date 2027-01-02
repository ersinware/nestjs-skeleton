# Core
variable "aws_region" {
  description = "AWS region for network resources."
  type        = string

  validation {
    condition     = can(regex("^[a-z]{2}(-[a-z]+)+-[0-9]+$", var.aws_region))
    error_message = "aws_region must be a valid AWS region identifier (e.g., eu-north-1)."
  }
}

variable "name_prefix" {
  description = "A project and environment prefix for AWS resource names."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]*[a-z0-9]$", var.name_prefix))
    error_message = "name_prefix must contain lowercase letters, digits or internal hyphens."
  }
}

# VPC & Subnets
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
  description = "Distinct AWS Availability Zones within aws_region, one per subnet in each tier."
  type        = list(string)

  validation {
    condition = (
      length(var.availability_zones) == 3 &&
      length(distinct(var.availability_zones)) == length(var.availability_zones) &&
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

variable "alb_subnet_name_prefix" {
  description = "Name tag prefix for Internal ALB subnets shared across layers."
  type        = string

  validation {
    condition     = length(trimspace(var.alb_subnet_name_prefix)) > 0
    error_message = "alb_subnet_name_prefix must be a non-empty string."
  }
}

variable "alb_subnet_cidrs" {
  description = "Distinct IPv4 CIDR blocks for the Internal ALB subnets, aligned with availability_zones."
  type        = list(string)

  validation {
    condition = (
      length(var.alb_subnet_cidrs) == length(var.availability_zones) &&
      length(distinct(var.alb_subnet_cidrs)) == length(var.alb_subnet_cidrs) &&
      alltrue([for cidr in var.alb_subnet_cidrs : can(cidrnetmask(cidr))])
    )
    error_message = "alb_subnet_cidrs must contain one distinct valid IPv4 CIDR block per Availability Zone."
  }
}

variable "ecs_subnet_name_prefix" {
  description = "Name tag prefix for private ECS subnets shared across layers."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_subnet_name_prefix)) > 0
    error_message = "ecs_subnet_name_prefix must be a non-empty string."
  }
}

variable "ecs_subnet_cidrs" {
  description = "Distinct IPv4 CIDR blocks for the Private ECS subnets, aligned with availability_zones."
  type        = list(string)

  validation {
    condition = (
      length(var.ecs_subnet_cidrs) == length(var.availability_zones) &&
      length(distinct(var.ecs_subnet_cidrs)) == length(var.ecs_subnet_cidrs) &&
      alltrue([for cidr in var.ecs_subnet_cidrs : can(cidrnetmask(cidr))])
    )
    error_message = "ecs_subnet_cidrs must contain one distinct valid IPv4 CIDR block per Availability Zone."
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
  description = "Distinct IPv4 CIDR blocks for the Isolated Data subnets, aligned with availability_zones."
  type        = list(string)

  validation {
    condition = (
      length(var.data_subnet_cidrs) == length(var.availability_zones) &&
      length(distinct(var.data_subnet_cidrs)) == length(var.data_subnet_cidrs) &&
      alltrue([for cidr in var.data_subnet_cidrs : can(cidrnetmask(cidr))])
    )
    error_message = "data_subnet_cidrs must contain one distinct valid IPv4 CIDR block per Availability Zone."
  }
}

# Security Groups & Ports
variable "alb_security_group_name" {
  description = "Name of the Internal ALB security group shared across layers."
  type        = string

  validation {
    condition     = length(trimspace(var.alb_security_group_name)) > 0
    error_message = "alb_security_group_name must be a non-empty string."
  }
}

variable "ecs_migration_security_group_name" {
  description = "Name of the ECS migration tasks security group shared with CI deployment."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_migration_security_group_name)) > 0
    error_message = "ecs_migration_security_group_name must be a non-empty string."
  }
}

variable "ecs_api_security_group_name" {
  description = "Name of the ECS API tasks security group shared across layers."
  type        = string

  validation {
    condition     = length(trimspace(var.ecs_api_security_group_name)) > 0
    error_message = "ecs_api_security_group_name must be a non-empty string."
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
