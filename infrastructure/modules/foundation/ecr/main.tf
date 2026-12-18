# Release Container Image Repository
resource "aws_ecr_repository" "release" {
  name                 = "${var.project}-${var.environment}-release"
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
        description  = "Retain the last ${var.ecr_retained_images_per_type} api images"
        selection = {
          tagStatus     = "tagged"
          tagPrefixList = ["api-"]
          countType     = "imageCountMoreThan"
          countNumber   = var.ecr_retained_images_per_type
        }
        action = {
          type = "expire"
        }
      },
      {
        rulePriority = 3
        description  = "Retain the last ${var.ecr_retained_images_per_type} migration images"
        selection = {
          tagStatus     = "tagged"
          tagPrefixList = ["migration-"]
          countType     = "imageCountMoreThan"
          countNumber   = var.ecr_retained_images_per_type
        }
        action = {
          type = "expire"
        }
      },
      {
        rulePriority = 4
        description  = "Retain the last ${var.ecr_retained_images_per_type} otel-collector images"
        selection = {
          tagStatus     = "tagged"
          tagPrefixList = ["otel-collector-"]
          countType     = "imageCountMoreThan"
          countNumber   = var.ecr_retained_images_per_type
        }
        action = {
          type = "expire"
        }
      },
      {
        rulePriority = 5
        description  = "Retain the last ${var.ecr_retained_images_per_type} fluent-bit images"
        selection = {
          tagStatus     = "tagged"
          tagPrefixList = ["fluent-bit-"]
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
