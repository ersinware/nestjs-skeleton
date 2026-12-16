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
  description = "AWS region for ECR and CloudTrail resources."
  type        = string

  validation {
    condition     = can(regex("^[a-z]{2}(-[a-z]+)+-[0-9]+$", var.aws_region))
    error_message = "aws_region must be a valid AWS region identifier (e.g., eu-north-1)."
  }
}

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
