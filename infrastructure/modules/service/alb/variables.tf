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
variable "vpc_id" {
  description = "ID of the VPC hosting the Internal ALB target group."
  type        = string

  validation {
    condition     = can(regex("^vpc-[0-9a-f]+$", var.vpc_id))
    error_message = "vpc_id must be a valid AWS VPC ID."
  }
}

variable "subnet_ids" {
  description = "Private ALB subnet IDs across distinct Availability Zones."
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

variable "alb_https_port" {
  description = "An integer HTTPS listener port between 1 and 65535."
  type        = number

  validation {
    condition     = var.alb_https_port >= 1 && var.alb_https_port <= 65535 && floor(var.alb_https_port) == var.alb_https_port
    error_message = "alb_https_port must be an integer HTTPS listener port between 1 and 65535."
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

variable "liveness_path" {
  description = "An absolute HTTP path for the API liveness probe."
  type        = string

  validation {
    condition     = can(regex("^/[a-zA-Z0-9_./-]+$", var.liveness_path))
    error_message = "liveness_path must be an absolute HTTP path for the API liveness probe."
  }
}
