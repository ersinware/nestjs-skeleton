# Release Container Image Repository
resource "aws_ecr_repository" "release" {
  name                 = var.repository_name
  image_tag_mutability = "IMMUTABLE"
  force_delete         = false

  image_scanning_configuration {
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = "AES256"
  }
}

resource "aws_ecr_lifecycle_policy" "release" {
  repository = aws_ecr_repository.release.name

  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Expire untagged images after ${var.ecr_untagged_retention_days} days"
        selection = {
          tagStatus   = "untagged"
          countType   = "sinceImagePushed"
          countUnit   = "days"
          countNumber = var.ecr_untagged_retention_days
        }
        action = {
          type = "expire"
        }
      },
      {
        rulePriority = 2
        description  = "Retain the last ${var.ecr_retained_images_per_type} ${var.image_types.api} images"
        selection = {
          tagStatus     = "tagged"
          tagPrefixList = ["${var.image_types.api}-"]
          countType     = "imageCountMoreThan"
          countNumber   = var.ecr_retained_images_per_type
        }
        action = {
          type = "expire"
        }
      },
      {
        rulePriority = 3
        description  = "Retain the last ${var.ecr_retained_images_per_type} ${var.image_types.migration} images"
        selection = {
          tagStatus     = "tagged"
          tagPrefixList = ["${var.image_types.migration}-"]
          countType     = "imageCountMoreThan"
          countNumber   = var.ecr_retained_images_per_type
        }
        action = {
          type = "expire"
        }
      },
      {
        rulePriority = 4
        description  = "Retain the last ${var.ecr_retained_images_per_type} ${var.image_types.otel_collector} images"
        selection = {
          tagStatus     = "tagged"
          tagPrefixList = ["${var.image_types.otel_collector}-"]
          countType     = "imageCountMoreThan"
          countNumber   = var.ecr_retained_images_per_type
        }
        action = {
          type = "expire"
        }
      },
      {
        rulePriority = 5
        description  = "Retain the last ${var.ecr_retained_images_per_type} ${var.image_types.fluent_bit} images"
        selection = {
          tagStatus     = "tagged"
          tagPrefixList = ["${var.image_types.fluent_bit}-"]
          countType     = "imageCountMoreThan"
          countNumber   = var.ecr_retained_images_per_type
        }
        action = {
          type = "expire"
        }
      }
    ]
  })
}
