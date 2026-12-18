# ECS Task Roles (targets for scoped iam:PassRole)
data "aws_iam_policy_document" "ecs_tasks_trust_policy" {
  statement {
    sid     = "ECSTasksAssumeRole"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [var.account]
    }
  }
}

resource "aws_iam_role" "ecs_execution" {
  name               = "${local.name_prefix}-ecs-execution-role"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_trust_policy.json
}

resource "aws_iam_role_policy_attachment" "ecs_execution_managed" {
  role       = aws_iam_role.ecs_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role" "ecs_migration_execution" {
  name               = "${local.name_prefix}-ecs-migration-execution-role"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_trust_policy.json
}

resource "aws_iam_role_policy_attachment" "ecs_migration_execution_managed" {
  role       = aws_iam_role.ecs_migration_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role" "ecs_runtime" {
  name               = "${local.name_prefix}-ecs-runtime-role"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_trust_policy.json
}

resource "aws_iam_role" "ecs_migration" {
  name               = "${local.name_prefix}-ecs-migration-role"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_trust_policy.json
}

# GitHub Actions OIDC Roles (restricted to production environment)
locals {
  ecs_iam_role_arns = [
    aws_iam_role.ecs_execution.arn,
    aws_iam_role.ecs_migration_execution.arn,
    aws_iam_role.ecs_runtime.arn,
    aws_iam_role.ecs_migration.arn,
  ]
}

# GitHub Terraform Role
resource "aws_iam_role" "github_terraform" {
  name               = "${local.name_prefix}-github-terraform-role"
  assume_role_policy = data.aws_iam_policy_document.github_oidc_trust_policy.json
}

data "aws_iam_policy_document" "github_terraform_permissions_policy" {
  statement {
    sid     = "TerraformServiceStateBucket"
    effect  = "Allow"
    actions = ["s3:ListBucket"]

    resources = [aws_s3_bucket.tfstate.arn]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["service/*"]
    }
  }

  statement {
    sid    = "TerraformServiceStateObjects"
    effect = "Allow"
    actions = [
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
    ]

    resources = ["${aws_s3_bucket.tfstate.arn}/service/*"]
  }

  statement {
    sid       = "PassECSRoles"
    effect    = "Allow"
    actions   = ["iam:PassRole"]
    resources = local.ecs_iam_role_arns

    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "github_terraform_permissions" {
  name   = "${local.name_prefix}-github-terraform-base"
  role   = aws_iam_role.github_terraform.id
  policy = data.aws_iam_policy_document.github_terraform_permissions_policy.json
}

# GitHub Image Build Role
resource "aws_iam_role" "github_image_build" {
  name               = "${local.name_prefix}-github-image-build-role"
  assume_role_policy = data.aws_iam_policy_document.github_oidc_trust_policy.json
}

data "aws_iam_policy_document" "github_image_build_permissions_policy" {
  statement {
    sid       = "ECRGetAuthToken"
    effect    = "Allow"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }

  statement {
    sid    = "ECRPushProjectImages"
    effect = "Allow"
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:BatchGetImage",
      "ecr:CompleteLayerUpload",
      "ecr:GetDownloadUrlForLayer",
      "ecr:InitiateLayerUpload",
      "ecr:PutImage",
      "ecr:UploadLayerPart",
      "ecr:DescribeImages",
      "ecr:DescribeRepositories",
    ]
    resources = ["arn:aws:ecr:${var.aws_region}:${var.account}:repository/${local.name_prefix}-*"]
  }
}

resource "aws_iam_role_policy" "github_image_build_permissions" {
  name   = "${local.name_prefix}-github-image-build-ecr"
  role   = aws_iam_role.github_image_build.id
  policy = data.aws_iam_policy_document.github_image_build_permissions_policy.json
}

# GitHub Deployment Role
resource "aws_iam_role" "github_deployment" {
  name               = "${local.name_prefix}-github-deployment-role"
  assume_role_policy = data.aws_iam_policy_document.github_oidc_trust_policy.json
}

data "aws_iam_policy_document" "github_deployment_permissions_policy" {
  statement {
    sid    = "ECSRunMigrationAndDeployService"
    effect = "Allow"
    actions = [
      "ecs:RunTask",
      "ecs:DescribeTasks",
      "ecs:UpdateService",
      "ecs:DescribeServices",
      "ecs:DescribeTaskDefinition",
      "ecs:RegisterTaskDefinition",
    ]
    resources = [
      "arn:aws:ecs:${var.aws_region}:${var.account}:cluster/${local.name_prefix}-*",
      "arn:aws:ecs:${var.aws_region}:${var.account}:service/${local.name_prefix}-*/*",
      "arn:aws:ecs:${var.aws_region}:${var.account}:task/${local.name_prefix}-*/*",
      "arn:aws:ecs:${var.aws_region}:${var.account}:task-definition/${local.name_prefix}-*:*",
    ]
  }

  statement {
    sid       = "PassECSRoles"
    effect    = "Allow"
    actions   = ["iam:PassRole"]
    resources = local.ecs_iam_role_arns

    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "github_deployment_permissions" {
  name   = "${local.name_prefix}-github-deployment-base"
  role   = aws_iam_role.github_deployment.id
  policy = data.aws_iam_policy_document.github_deployment_permissions_policy.json
}

# CloudShell Operator Role
data "aws_iam_policy_document" "cloudshell_operator_trust_policy" {
  statement {
    sid     = "CloudShellOperatorAssumeRole"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "AWS"
      identifiers = var.cloudshell_operator_principal_arns
    }
  }
}

resource "aws_iam_role" "cloudshell_operator" {
  name               = "${local.name_prefix}-cloudshell-operator-role"
  assume_role_policy = data.aws_iam_policy_document.cloudshell_operator_trust_policy.json
}

# Account-level AWS Service-Linked Roles
resource "aws_iam_service_linked_role" "elasticache" {
  aws_service_name = "elasticache.amazonaws.com"
}

# Grafana Integration Role (uncomment when Grafana Cloud is configured in Section 4)
# data "aws_iam_policy_document" "grafana_trust_policy" {
#   statement {
#     sid     = "GrafanaCloudWatchAssumeRole"
#     effect  = "Allow"
#     actions = ["sts:AssumeRole"]
#
#     principals {
#       type        = "AWS"
#       identifiers = ["arn:aws:iam::${var.grafana_aws_account_id}:root"]
#     }
#
#     condition {
#       test     = "StringEquals"
#       variable = "sts:ExternalId"
#       values   = [var.grafana_external_id]
#     }
#   }
# }
#
# resource "aws_iam_role" "grafana_integration" {
#   name               = "${local.name_prefix}-grafana-integration-role"
#   assume_role_policy = data.aws_iam_policy_document.grafana_trust_policy.json
# }
#
# resource "aws_iam_role_policy_attachment" "grafana_permissions" {
#   role       = aws_iam_role.grafana_integration.name
#   policy_arn = "arn:aws:iam::aws:policy/CloudWatchReadOnlyAccess"
# }
