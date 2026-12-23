locals {
  name_prefix                  = "${var.project}-${var.environment}"
  ecs_cluster_arn              = "arn:aws:ecs:${var.aws_region}:${var.account}:cluster/${var.ecs_cluster_name}"
  ecs_api_service_arn          = "arn:aws:ecs:${var.aws_region}:${var.account}:service/${var.ecs_cluster_name}/${local.name_prefix}-api"
  ecr_repository_arn_pattern   = "arn:aws:ecr:${var.aws_region}:${var.account}:repository/${local.name_prefix}-*"
  alb_target_group_arn_pattern = "arn:aws:elasticloadbalancing:${var.aws_region}:${var.account}:targetgroup/${local.name_prefix}-*"

  ecs_iam_role_arns = [
    aws_iam_role.ecs_execution.arn,
    aws_iam_role.ecs_migration_execution.arn,
    aws_iam_role.ecs_runtime.arn,
    aws_iam_role.ecs_migration.arn,
  ]
}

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
  name               = var.ecs_execution_role_name
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_trust_policy.json
}

resource "aws_iam_role_policy_attachment" "ecs_execution_managed" {
  role       = aws_iam_role.ecs_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role" "ecs_migration_execution" {
  name               = var.ecs_migration_execution_role_name
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_trust_policy.json
}

resource "aws_iam_role_policy_attachment" "ecs_migration_execution_managed" {
  role       = aws_iam_role.ecs_migration_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role" "ecs_runtime" {
  name               = var.ecs_runtime_role_name
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_trust_policy.json
}

resource "aws_iam_role" "ecs_migration" {
  name               = var.ecs_migration_role_name
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_trust_policy.json
}

# GitHub Actions OIDC Roles (restricted to production environment)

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
      "ecr:DescribeImages",
      "ecr:DescribeRepositories",
      "ecr:GetDownloadUrlForLayer",
      "ecr:InitiateLayerUpload",
      "ecr:PutImage",
      "ecr:UploadLayerPart",
    ]
    resources = [local.ecr_repository_arn_pattern]
  }
}

resource "aws_iam_policy" "github_image_build" {
  name        = "${local.name_prefix}-github-image-build"
  description = "ECR authentication and project repository image push permissions for GitHub Actions."
  policy      = data.aws_iam_policy_document.github_image_build_permissions_policy.json
}

resource "aws_iam_role_policy_attachment" "github_image_build" {
  role       = aws_iam_role.github_image_build.name
  policy_arn = aws_iam_policy.github_image_build.arn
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
      "s3:DeleteObject",
      "s3:GetObject",
      "s3:PutObject",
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

  statement {
    sid    = "IAMReadECSRoles"
    effect = "Allow"
    actions = [
      "iam:GetRole",
      "iam:ListRoleTags",
    ]
    resources = [
      aws_iam_role.ecs_execution.arn,
      aws_iam_role.ecs_runtime.arn,
    ]
  }

  statement {
    sid    = "IAMManageECSRuntimeAssetsPolicy"
    effect = "Allow"
    actions = [
      "iam:DeleteRolePolicy",
      "iam:GetRolePolicy",
      "iam:PutRolePolicy",
    ]
    resources = [aws_iam_role.ecs_runtime.arn]
  }

  statement {
    sid    = "ECRReadProjectRepositories"
    effect = "Allow"
    actions = [
      "ecr:DescribeImages",
      "ecr:DescribeRepositories",
      "ecr:ListTagsForResource",
    ]
    resources = [local.ecr_repository_arn_pattern]
  }

  statement {
    sid       = "EC2FoundationReadOnly"
    effect    = "Allow"
    actions   = ["ec2:Describe*"]
    resources = ["*"]
  }

  statement {
    sid    = "EC2CloudFrontIngressRules"
    effect = "Allow"
    actions = [
      "ec2:AuthorizeSecurityGroupIngress",
      "ec2:ModifySecurityGroupRules",
      "ec2:RevokeSecurityGroupIngress",
      "ec2:UpdateSecurityGroupRuleDescriptionsIngress",
    ]
    resources = [
      "arn:aws:ec2:${var.aws_region}:${var.account}:security-group/*",
      "arn:aws:ec2:${var.aws_region}:${var.account}:security-group-rule/*",
    ]
  }

  statement {
    sid    = "EC2TagSecurityGroupRules"
    effect = "Allow"
    actions = [
      "ec2:CreateTags",
      "ec2:DeleteTags",
    ]
    resources = ["arn:aws:ec2:${var.aws_region}:${var.account}:security-group-rule/*"]
  }

  statement {
    sid       = "ElastiCacheReadOnly"
    effect    = "Allow"
    actions   = ["elasticache:Describe*"]
    resources = ["*"]
  }

  statement {
    sid     = "ElastiCacheManageValkey"
    effect  = "Allow"
    actions = ["elasticache:*"]
    resources = [
      "arn:aws:elasticache:${var.aws_region}:${var.account}:cluster:${local.name_prefix}-*",
      "arn:aws:elasticache:${var.aws_region}:${var.account}:parametergroup:${local.name_prefix}-*",
      "arn:aws:elasticache:${var.aws_region}:${var.account}:replicationgroup:${local.name_prefix}-*",
      "arn:aws:elasticache:${var.aws_region}:${var.account}:subnetgroup:${local.name_prefix}-*",
    ]
  }

  statement {
    sid    = "S3ManageAssetsBucketConfig"
    effect = "Allow"
    actions = [
      "s3:CreateBucket",
      "s3:DeleteBucket*",
      "s3:GetAccelerateConfiguration",
      "s3:GetBucket*",
      "s3:GetEncryptionConfiguration",
      "s3:GetLifecycleConfiguration",
      "s3:GetReplicationConfiguration",
      "s3:ListBucket",
      "s3:PutBucket*",
      "s3:PutEncryptionConfiguration",
      "s3:PutLifecycleConfiguration",
    ]
    resources = ["arn:aws:s3:::${local.name_prefix}-assets-${var.account}"]
  }

  statement {
    sid    = "ACMRequestAndListCertificates"
    effect = "Allow"
    actions = [
      "acm:ListCertificates",
      "acm:RequestCertificate",
    ]
    resources = ["*"]
  }

  statement {
    sid     = "ACMManageCertificates"
    effect  = "Allow"
    actions = ["acm:*"]
    resources = [
      "arn:aws:acm:${var.aws_region}:${var.account}:certificate/*",
      "arn:aws:acm:us-east-1:${var.account}:certificate/*",
    ]
  }

  statement {
    sid       = "ELBv2ReadOnly"
    effect    = "Allow"
    actions   = ["elasticloadbalancing:Describe*"]
    resources = ["*"]
  }

  statement {
    sid     = "ELBv2ManageALB"
    effect  = "Allow"
    actions = ["elasticloadbalancing:*"]
    resources = [
      "arn:aws:elasticloadbalancing:${var.aws_region}:${var.account}:loadbalancer/app/${local.name_prefix}-*",
      local.alb_target_group_arn_pattern,
      "arn:aws:elasticloadbalancing:${var.aws_region}:${var.account}:listener/app/${local.name_prefix}-*",
    ]
  }

  statement {
    sid       = "CloudFrontManageCDN"
    effect    = "Allow"
    actions   = ["cloudfront:*"]
    resources = ["*"]
  }

  statement {
    sid       = "ECSReadCluster"
    effect    = "Allow"
    actions   = ["ecs:DescribeClusters"]
    resources = [local.ecs_cluster_arn]
  }

  statement {
    sid    = "ECSManageAPIService"
    effect = "Allow"
    actions = [
      "ecs:CreateService",
      "ecs:DeleteService",
      "ecs:DescribeServices",
      "ecs:ListTagsForResource",
      "ecs:TagResource",
      "ecs:UntagResource",
      "ecs:UpdateService",
    ]
    resources = [
      local.ecs_cluster_arn,
      local.ecs_api_service_arn,
    ]
  }

  statement {
    sid    = "ECSRegisterAndReadTaskDefinitions"
    effect = "Allow"
    actions = [
      "ecs:DescribeTaskDefinition",
      "ecs:RegisterTaskDefinition",
    ]
    resources = ["*"]
  }

  statement {
    sid    = "ECSManageAPITaskDefinitions"
    effect = "Allow"
    actions = [
      "ecs:DeleteTaskDefinitions",
      "ecs:DeregisterTaskDefinition",
      "ecs:ListTagsForResource",
      "ecs:TagResource",
      "ecs:UntagResource",
    ]
    resources = ["arn:aws:ecs:${var.aws_region}:${var.account}:task-definition/${var.ecs_api_task_family}:*"]
  }

  statement {
    sid       = "ApplicationAutoScalingManageECS"
    effect    = "Allow"
    actions   = ["application-autoscaling:*"]
    resources = ["*"]
  }

  statement {
    sid       = "CloudWatchLogsDescribeGroups"
    effect    = "Allow"
    actions   = ["logs:DescribeLogGroups"]
    resources = ["*"]
  }

  statement {
    sid    = "CloudWatchLogsManageECSGroups"
    effect = "Allow"
    actions = [
      "logs:CreateLogGroup",
      "logs:DeleteLogGroup",
      "logs:DeleteRetentionPolicy",
      "logs:ListTagsForResource",
      "logs:PutRetentionPolicy",
      "logs:TagResource",
      "logs:UntagResource",
    ]
    resources = [
      "arn:aws:logs:${var.aws_region}:${var.account}:log-group:/ecs/${local.name_prefix}-*",
      "arn:aws:logs:${var.aws_region}:${var.account}:log-group:/ecs/${local.name_prefix}-*:*",
    ]
  }
}

resource "aws_iam_policy" "github_terraform" {
  name        = "${local.name_prefix}-github-terraform"
  description = "Service layer Terraform state, discovery, and resource management permissions for GitHub Actions."
  policy      = data.aws_iam_policy_document.github_terraform_permissions_policy.json
}

resource "aws_iam_role_policy_attachment" "github_terraform" {
  role       = aws_iam_role.github_terraform.name
  policy_arn = aws_iam_policy.github_terraform.arn
}

# GitHub Deployment Role
resource "aws_iam_role" "github_deployment" {
  name               = "${local.name_prefix}-github-deployment-role"
  assume_role_policy = data.aws_iam_policy_document.github_oidc_trust_policy.json
}

data "aws_iam_policy_document" "github_deployment_permissions_policy" {
  statement {
    sid       = "ECSRunMigrationTask"
    effect    = "Allow"
    actions   = ["ecs:RunTask"]
    resources = ["arn:aws:ecs:${var.aws_region}:${var.account}:task-definition/${var.ecs_migration_task_family}:*"]

    condition {
      test     = "ArnEquals"
      variable = "ecs:cluster"
      values   = [local.ecs_cluster_arn]
    }
  }

  statement {
    sid    = "ECSInspectMigrationAndTasks"
    effect = "Allow"
    actions = [
      "ecs:DescribeTasks",
      "ecs:ListTasks",
    ]
    resources = [
      local.ecs_cluster_arn,
      "arn:aws:ecs:${var.aws_region}:${var.account}:task/${var.ecs_cluster_name}/*",
    ]
  }

  statement {
    sid    = "ECSDeployAPIService"
    effect = "Allow"
    actions = [
      "ecs:DescribeServices",
      "ecs:UpdateService",
    ]
    resources = [
      local.ecs_cluster_arn,
      local.ecs_api_service_arn,
    ]
  }

  statement {
    sid    = "ECSManageTaskDefinitions"
    effect = "Allow"
    actions = [
      "ecs:DescribeTaskDefinition",
      "ecs:RegisterTaskDefinition",
    ]
    resources = ["*"]
  }

  statement {
    sid       = "ECRReadProjectImages"
    effect    = "Allow"
    actions   = ["ecr:DescribeImages"]
    resources = [local.ecr_repository_arn_pattern]
  }

  statement {
    sid    = "EC2ReadMigrationNetwork"
    effect = "Allow"
    actions = [
      "ec2:DescribeSecurityGroups",
      "ec2:DescribeSubnets",
    ]
    resources = ["*"]
  }

  statement {
    sid       = "ELBv2ReadTargetHealth"
    effect    = "Allow"
    actions   = ["elasticloadbalancing:DescribeTargetHealth"]
    resources = [local.alb_target_group_arn_pattern]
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

resource "aws_iam_policy" "github_deployment" {
  name        = "${local.name_prefix}-github-deployment"
  description = "ECS migration execution, API service rollout, and read-only deployment verification permissions."
  policy      = data.aws_iam_policy_document.github_deployment_permissions_policy.json
}

resource "aws_iam_role_policy_attachment" "github_deployment" {
  role       = aws_iam_role.github_deployment.name
  policy_arn = aws_iam_policy.github_deployment.arn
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
  name               = var.cloudshell_operator_role_name
  assume_role_policy = data.aws_iam_policy_document.cloudshell_operator_trust_policy.json
}

# Account-level AWS Service-Linked Roles
resource "aws_iam_service_linked_role" "elasticache" {
  aws_service_name = "elasticache.amazonaws.com"
}

resource "aws_iam_service_linked_role" "elasticloadbalancing" {
  aws_service_name = "elasticloadbalancing.amazonaws.com"
}

resource "aws_iam_service_linked_role" "ecs_application_autoscaling" {
  aws_service_name = "ecs.application-autoscaling.amazonaws.com"
}

resource "aws_iam_service_linked_role" "cloudfront_vpc_origin" {
  aws_service_name = "vpcorigin.cloudfront.amazonaws.com"
}

# Grafana Cloud Integration Role (CloudWatch Metric Scrape)
data "aws_iam_policy_document" "grafana_integration_trust_policy" {
  statement {
    sid     = "GrafanaCloudWatchAssumeRole"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${var.grafana_aws_account_id}:root"]
    }

    condition {
      test     = "StringEquals"
      variable = "sts:ExternalId"
      values   = [var.grafana_external_id]
    }
  }
}

resource "aws_iam_role" "grafana_integration" {
  name               = "${local.name_prefix}-grafana-integration-role"
  assume_role_policy = data.aws_iam_policy_document.grafana_integration_trust_policy.json
}

data "aws_iam_policy_document" "grafana_integration_permissions_policy" {
  statement {
    sid    = "GrafanaCloudWatchMetricScrape"
    effect = "Allow"
    actions = [
      "cloudwatch:GetMetricData",
      "cloudwatch:ListMetrics",
      "tag:GetResources",
    ]
    resources = ["*"]
  }
}

resource "aws_iam_policy" "grafana_integration" {
  name        = "${local.name_prefix}-grafana-integration"
  description = "Read-only CloudWatch metrics and resource tag discovery permissions for Grafana Cloud Metric Scrape."
  policy      = data.aws_iam_policy_document.grafana_integration_permissions_policy.json
}

resource "aws_iam_role_policy_attachment" "grafana_integration" {
  role       = aws_iam_role.grafana_integration.name
  policy_arn = aws_iam_policy.grafana_integration.arn
}
