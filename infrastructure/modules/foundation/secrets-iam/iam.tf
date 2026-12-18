locals {
  name_prefix = "${var.project}-${var.environment}"
}

# Bootstrap IAM Role Lookups
data "aws_iam_role" "ecs_execution" {
  name = "${local.name_prefix}-ecs-execution-role"
}

data "aws_iam_role" "ecs_migration_execution" {
  name = "${local.name_prefix}-ecs-migration-execution-role"
}

data "aws_iam_role" "cloudshell_operator" {
  name = "${local.name_prefix}-cloudshell-operator-role"
}

# API ECS Task Execution Role SSM Policy
data "aws_iam_policy_document" "ecs_execution_ssm_permissions_policy" {
  statement {
    sid    = "ReadRuntimeAndObservabilityParameters"
    effect = "Allow"
    actions = [
      "ssm:GetParameter",
      "ssm:GetParameters",
    ]
    resources = [
      local.ssm_parameter_arns.db_runtime_url,
      local.ssm_parameter_arns.db_replica_url,
      local.ssm_parameter_arns.app_hashing_key,
      local.ssm_parameter_arns.app_jwt_access_secret,
      local.ssm_parameter_arns.app_jwt_refresh_secret,
      local.ssm_parameter_arns.app_jwt_invite_secret,
      local.ssm_parameter_arns.app_jwt_activation_secret,
      local.ssm_parameter_arns.app_jwt_upload_secret,
      local.ssm_parameter_arns.app_jwt_email_confirm_secret,
      local.ssm_parameter_arns.app_email_api_key,
      local.ssm_parameter_arns.app_sentry_dsn,
      local.ssm_parameter_arns.observability_loki_token,
      local.ssm_parameter_arns.observability_loki_host,
      local.ssm_parameter_arns.observability_loki_instance_id,
      local.ssm_parameter_arns.observability_otlp_headers,
      local.ssm_parameter_arns.observability_otlp_endpoint,
    ]
  }
}

resource "aws_iam_role_policy" "ecs_execution_ssm_permissions" {
  name   = "${local.name_prefix}-ecs-execution-ssm"
  role   = data.aws_iam_role.ecs_execution.name
  policy = data.aws_iam_policy_document.ecs_execution_ssm_permissions_policy.json
}

# Migration ECS Task Execution Role SSM Policy
data "aws_iam_policy_document" "ecs_migration_execution_ssm_permissions_policy" {
  statement {
    sid    = "ReadMigrationAndLokiParameters"
    effect = "Allow"
    actions = [
      "ssm:GetParameter",
      "ssm:GetParameters",
    ]
    resources = [
      local.ssm_parameter_arns.db_migration_url,
      local.ssm_parameter_arns.observability_loki_token,
      local.ssm_parameter_arns.observability_loki_host,
      local.ssm_parameter_arns.observability_loki_instance_id,
    ]
  }
}

resource "aws_iam_role_policy" "ecs_migration_execution_ssm_permissions" {
  name   = "${local.name_prefix}-ecs-migration-execution-ssm"
  role   = data.aws_iam_role.ecs_migration_execution.name
  policy = data.aws_iam_policy_document.ecs_migration_execution_ssm_permissions_policy.json
}

# CloudShell Operator Role SSM Policy
data "aws_iam_policy_document" "cloudshell_operator_ssm_permissions_policy" {
  statement {
    sid    = "ReadDatabaseParameters"
    effect = "Allow"
    actions = [
      "ssm:GetParameter",
      "ssm:GetParameters",
    ]
    resources = [
      local.ssm_parameter_arns.db_master_password,
      local.ssm_parameter_arns.db_migration_url,
      local.ssm_parameter_arns.db_runtime_url,
      local.ssm_parameter_arns.db_replica_url,
    ]
  }
}

resource "aws_iam_role_policy" "cloudshell_operator_ssm_permissions" {
  name   = "${local.name_prefix}-cloudshell-operator-ssm"
  role   = data.aws_iam_role.cloudshell_operator.name
  policy = data.aws_iam_policy_document.cloudshell_operator_ssm_permissions_policy.json
}
