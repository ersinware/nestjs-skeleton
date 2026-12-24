# Repository
variable "repository_name" {
  description = "Name of the release ECR repository shared across layers."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9]+([._/-][a-z0-9]+)*$", var.repository_name))
    error_message = "repository_name must be a valid ECR repository name."
  }
}

variable "image_types" {
  description = "Distinct release image types used by the ECR publisher and tag selectors."
  type = object({
    api            = string
    migration      = string
    otel_collector = string
    fluent_bit     = string
  })

  validation {
    condition     = length(distinct(values(var.image_types))) == length(var.image_types) && alltrue([for image in values(var.image_types) : can(regex("^[a-z][a-z0-9-]*$", image))])
    error_message = "image_types must be unique lowercase names starting with a letter and containing only letters, digits and hyphens."
  }
}

# Lifecycle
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
