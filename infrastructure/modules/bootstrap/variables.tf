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
  description = "Project identifier used in resource naming and default tags."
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
  description = "AWS region for bootstrap resources."
  type        = string

  validation {
    condition     = length(trimspace(var.aws_region)) > 0
    error_message = "aws_region must be a non-empty string."
  }
}

# GitHub OIDC
variable "github_repository" {
  description = "GitHub repository allowed to assume OIDC roles (owner/repo)."
  type        = string

  validation {
    condition     = can(regex("^[^/]+/[^/]+$", var.github_repository))
    error_message = "github_repository must be in owner/repo format."
  }
}

variable "github_environment" {
  description = "GitHub deployment environment name bound to the OIDC subject claim."
  type        = string

  validation {
    condition     = length(trimspace(var.github_environment)) > 0
    error_message = "github_environment must be a non-empty string."
  }
}

# CloudShell Operator
variable "cloudshell_operator_principal_arns" {
  description = "IAM/SSO principal ARNs in the account allowed to assume the CloudShell operator role."
  type        = list(string)

  validation {
    condition     = length(var.cloudshell_operator_principal_arns) > 0 && alltrue([for arn in var.cloudshell_operator_principal_arns : can(regex("^arn:aws:iam::[0-9]{12}:", arn))])
    error_message = "At least one valid IAM/SSO principal ARN (arn:aws:iam::<account_id>:...) must be provided."
  }
}

# Uncomment when Grafana Cloud integration is configured (Section 4).
# variable "grafana_aws_account_id" {
#   description = "Grafana Cloud AWS account ID for CloudWatch integration trust policy."
#   type        = string
#
#   validation {
#     condition     = can(regex("^[0-9]{12}$", var.grafana_aws_account_id))
#     error_message = "grafana_aws_account_id must be a 12-digit AWS account ID."
#   }
# }
#
# variable "grafana_external_id" {
#   description = "Grafana Cloud ExternalId for CloudWatch integration trust policy."
#   type        = string
#   sensitive   = true
#
#   validation {
#     condition     = length(trimspace(var.grafana_external_id)) > 0
#     error_message = "grafana_external_id must be a non-empty string."
#   }
# }
