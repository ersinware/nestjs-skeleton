locals {
  # Terraform State
  service_state_objects = "${var.service_state_prefix}/*"

  # Network & ALB
  security_group_rule_arn_pattern = "arn:aws:ec2:${var.aws_region}:${var.account}:security-group-rule/*"
  alb_target_group_arn_pattern    = "arn:aws:elasticloadbalancing:${var.aws_region}:${var.account}:targetgroup/${var.name_prefix}-*"

  # ECR
  ecr_repository_arn_pattern = "arn:aws:ecr:${var.aws_region}:${var.account}:repository/${var.name_prefix}-*"

  # ECS
  ecs_tasks_principal       = "ecs-tasks.amazonaws.com"
  ecs_cluster_arn           = "arn:aws:ecs:${var.aws_region}:${var.account}:cluster/${var.ecs_cluster_name}"
  ecs_api_service_arn       = "arn:aws:ecs:${var.aws_region}:${var.account}:service/${var.ecs_cluster_name}/${var.ecs_api_service_name}"
  ecs_log_group_arn_pattern = "arn:aws:logs:${var.aws_region}:${var.account}:log-group:${var.ecs_log_group_prefix}*"

  ecs_iam_role_arns = [
    aws_iam_role.ecs_migration_execution.arn,
    aws_iam_role.ecs_execution.arn,
    aws_iam_role.ecs_migration.arn,
    aws_iam_role.ecs_runtime.arn,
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
      identifiers = [local.ecs_tasks_principal]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [var.account]
    }
  }
}

resource "aws_iam_role" "ecs_db_bootstrap_execution" {
  name               = var.ecs_db_bootstrap_execution_role_name
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_trust_policy.json
}

resource "aws_iam_role_policy_attachment" "ecs_db_bootstrap_execution_managed" {
  role       = aws_iam_role.ecs_db_bootstrap_execution.name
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

resource "aws_iam_role" "ecs_execution" {
  name               = var.ecs_execution_role_name
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_trust_policy.json
}

resource "aws_iam_role_policy_attachment" "ecs_execution_managed" {
  role       = aws_iam_role.ecs_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role" "ecs_migration" {
  name               = var.ecs_migration_role_name
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_trust_policy.json
}

resource "aws_iam_role" "ecs_runtime" {
  name               = var.ecs_runtime_role_name
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_trust_policy.json
}

# GitHub Actions OIDC Roles (restricted to production environment)

# GitHub Image Build Role
resource "aws_iam_role" "github_image_build" {
  name               = "${var.name_prefix}-github-image-build-role"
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
  name        = "${var.name_prefix}-github-image-build"
  description = "ECR authentication and project repository image push permissions for GitHub Actions."
  policy      = data.aws_iam_policy_document.github_image_build_permissions_policy.json
}

resource "aws_iam_role_policy_attachment" "github_image_build" {
  role       = aws_iam_role.github_image_build.name
  policy_arn = aws_iam_policy.github_image_build.arn
}

# GitHub Terraform Role
resource "aws_iam_role" "github_terraform" {
  name               = "${var.name_prefix}-github-terraform-role"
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
      values   = [local.service_state_objects]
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

    resources = ["${aws_s3_bucket.tfstate.arn}/${local.service_state_objects}"]
  }

  statement {
    sid       = "PassECSRoles"
    effect    = "Allow"
    actions   = ["iam:PassRole"]
    resources = local.ecs_iam_role_arns

    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = [local.ecs_tasks_principal]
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
      local.security_group_rule_arn_pattern,
    ]
  }

  statement {
    sid    = "EC2TagSecurityGroupRules"
    effect = "Allow"
    actions = [
      "ec2:CreateTags",
      "ec2:DeleteTags",
    ]
    resources = [local.security_group_rule_arn_pattern]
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
      "arn:aws:elasticache:${var.aws_region}:${var.account}:cluster:${var.name_prefix}-*",
      "arn:aws:elasticache:${var.aws_region}:${var.account}:parametergroup:${var.name_prefix}-*",
      "arn:aws:elasticache:${var.aws_region}:${var.account}:replicationgroup:${var.name_prefix}-*",
      "arn:aws:elasticache:${var.aws_region}:${var.account}:subnetgroup:${var.name_prefix}-*",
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
    resources = ["arn:aws:s3:::${var.assets_bucket_name}"]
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
      "arn:aws:acm:${var.viewer_certificate_region}:${var.account}:certificate/*",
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
      "arn:aws:elasticloadbalancing:${var.aws_region}:${var.account}:loadbalancer/app/${var.name_prefix}-*",
      local.alb_target_group_arn_pattern,
      "arn:aws:elasticloadbalancing:${var.aws_region}:${var.account}:listener/app/${var.name_prefix}-*",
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
    sid    = "ECSRegisterAndDeregisterTaskDefinitions"
    effect = "Allow"
    actions = [
      "ecs:DeregisterTaskDefinition",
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
      local.ecs_log_group_arn_pattern,
      "${local.ecs_log_group_arn_pattern}:*",
    ]
  }
}

resource "aws_iam_policy" "github_terraform" {
  name        = "${var.name_prefix}-github-terraform"
  description = "Service layer Terraform state, discovery, and resource management permissions for GitHub Actions."
  policy      = data.aws_iam_policy_document.github_terraform_permissions_policy.json
}

resource "aws_iam_role_policy_attachment" "github_terraform" {
  role       = aws_iam_role.github_terraform.name
  policy_arn = aws_iam_policy.github_terraform.arn
}

# GitHub Deployment Role
resource "aws_iam_role" "github_deployment" {
  name               = "${var.name_prefix}-github-deployment-role"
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
    sid       = "ECSTagMigrationTaskOnRun"
    effect    = "Allow"
    actions   = ["ecs:TagResource"]
    resources = ["arn:aws:ecs:${var.aws_region}:${var.account}:task/${var.ecs_cluster_name}/*"]

    condition {
      test     = "StringEquals"
      variable = "ecs:CreateAction"
      values   = ["RunTask"]
    }
  }

  statement {
    sid       = "ECSListClusterTasks"
    effect    = "Allow"
    actions   = ["ecs:ListTasks"]
    resources = ["*"]

    condition {
      test     = "ArnEquals"
      variable = "ecs:cluster"
      values   = [local.ecs_cluster_arn]
    }
  }

  statement {
    sid       = "ECSInspectMigrationTasks"
    effect    = "Allow"
    actions   = ["ecs:DescribeTasks"]
    resources = ["arn:aws:ecs:${var.aws_region}:${var.account}:task/${var.ecs_cluster_name}/*"]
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
    resources = ["*"]
  }

  statement {
    sid       = "PassECSRoles"
    effect    = "Allow"
    actions   = ["iam:PassRole"]
    resources = local.ecs_iam_role_arns

    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = [local.ecs_tasks_principal]
    }
  }
}

resource "aws_iam_policy" "github_deployment" {
  name        = "${var.name_prefix}-github-deployment"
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
  name               = "${var.name_prefix}-grafana-integration-role"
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
  name        = "${var.name_prefix}-grafana-integration"
  description = "Read-only CloudWatch metrics and resource tag discovery permissions for Grafana Cloud Metric Scrape."
  policy      = data.aws_iam_policy_document.grafana_integration_permissions_policy.json
}

resource "aws_iam_role_policy_attachment" "grafana_integration" {
  role       = aws_iam_role.grafana_integration.name
  policy_arn = aws_iam_policy.grafana_integration.arn
}
