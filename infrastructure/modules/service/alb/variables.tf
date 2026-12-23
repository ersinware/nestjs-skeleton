# Core
variable "project" {
  description = "Project identifier used in load balancer and target group naming."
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

# Network
variable "vpc_id" {
  description = "ID of the VPC hosting the Internal ALB target group."
  type        = string

  validation {
    condition     = can(regex("^vpc-[0-9a-f]+$", var.vpc_id))
    error_message = "vpc_id must be a valid AWS VPC ID."
  }
}

variable "subnet_ids" {
  description = "Three private ALB subnet IDs across distinct Availability Zones."
  type        = list(string)

  validation {
    condition = (
      length(var.subnet_ids) == 3 &&
      length(distinct(var.subnet_ids)) == 3 &&
      alltrue([for id in var.subnet_ids : can(regex("^subnet-[0-9a-f]+$", id))])
    )
    error_message = "subnet_ids must contain 3 distinct valid AWS subnet IDs."
  }
}

variable "security_group_id" {
  description = "Security group ID attached to the Internal ALB."
  type        = string

  validation {
    condition     = can(regex("^sg-[0-9a-f]+$", var.security_group_id))
    error_message = "security_group_id must be a valid AWS security group ID."
  }
}

# TLS
variable "certificate_arn" {
  description = "ARN of the validated regional ACM certificate attached to the Internal ALB HTTPS listener."
  type        = string

  validation {
    condition     = can(regex("^arn:aws:acm:[a-z]{2}(-[a-z]+)+-[0-9]+:[0-9]{12}:certificate/[0-9a-f-]+$", var.certificate_arn))
    error_message = "certificate_arn must be a valid AWS ACM certificate ARN."
  }
}

# Target Group
variable "app_port" {
  description = "TCP port on which ECS API containers receive traffic from the Internal ALB."
  type        = number

  validation {
    condition     = var.app_port >= 1 && var.app_port <= 65535 && floor(var.app_port) == var.app_port
    error_message = "app_port must be an integer between 1 and 65535."
  }
}
