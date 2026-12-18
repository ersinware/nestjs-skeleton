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
