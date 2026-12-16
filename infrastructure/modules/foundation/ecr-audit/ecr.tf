# Release Container Image Repository (lifecycle policy is added in Section 3.1)
resource "aws_ecr_repository" "release" {
  name                 = "${local.name_prefix}-release"
  image_tag_mutability = "IMMUTABLE"
  force_delete         = false

  image_scanning_configuration {
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = "AES256"
  }
}
