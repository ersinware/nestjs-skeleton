# Bootstrap IAM Role Lookups
data "aws_iam_role" "ecs_db_bootstrap_execution" {
  name = var.ecs_db_bootstrap_execution_role_name
}

data "aws_iam_role" "ecs_migration_execution" {
  name = var.ecs_migration_execution_role_name
}

data "aws_iam_role" "ecs_execution" {
  name = var.ecs_execution_role_name
}

data "aws_iam_role" "cloudshell_operator" {
  name = var.cloudshell_operator_role_name
}

# DB Bootstrap ECS Task Execution Role SSM Policy
data "aws_iam_policy_document" "ecs_db_bootstrap_execution_ssm_permissions_policy" {
  statement {
    sid    = "ReadDatabaseAndLokiParameters"
    effect = "Allow"
    actions = [
      "ssm:GetParameter",
      "ssm:GetParameters",
    ]
    resources = [
      var.ssm_parameter_arns.db_master_password,
      var.ssm_parameter_arns.db_migration_url,
      var.ssm_parameter_arns.db_runtime_url,
      var.ssm_parameter_arns.db_replica_url,
      var.ssm_parameter_arns.observability_loki_token,
      var.ssm_parameter_arns.observability_loki_host,
      var.ssm_parameter_arns.observability_loki_instance_id,
    ]
  }
}

resource "aws_iam_role_policy" "ecs_db_bootstrap_execution_ssm_permissions" {
  name   = "${var.name_prefix}-ecs-db-bootstrap-execution-ssm"
  role   = data.aws_iam_role.ecs_db_bootstrap_execution.name
  policy = data.aws_iam_policy_document.ecs_db_bootstrap_execution_ssm_permissions_policy.json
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
      var.ssm_parameter_arns.db_migration_url,
      var.ssm_parameter_arns.observability_loki_token,
      var.ssm_parameter_arns.observability_loki_host,
      var.ssm_parameter_arns.observability_loki_instance_id,
    ]
  }
}

resource "aws_iam_role_policy" "ecs_migration_execution_ssm_permissions" {
  name   = "${var.name_prefix}-ecs-migration-execution-ssm"
  role   = data.aws_iam_role.ecs_migration_execution.name
  policy = data.aws_iam_policy_document.ecs_migration_execution_ssm_permissions_policy.json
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
      var.ssm_parameter_arns.db_runtime_url,
      var.ssm_parameter_arns.db_replica_url,
      var.ssm_parameter_arns.app_hashing_key,
      var.ssm_parameter_arns.app_jwt_access_secret,
      var.ssm_parameter_arns.app_jwt_refresh_secret,
      var.ssm_parameter_arns.app_jwt_invite_secret,
      var.ssm_parameter_arns.app_jwt_activation_secret,
      var.ssm_parameter_arns.app_jwt_upload_secret,
      var.ssm_parameter_arns.app_jwt_email_confirm_secret,
      var.ssm_parameter_arns.app_email_api_key,
      var.ssm_parameter_arns.app_sentry_dsn,
      var.ssm_parameter_arns.observability_loki_token,
      var.ssm_parameter_arns.observability_loki_host,
      var.ssm_parameter_arns.observability_loki_instance_id,
      var.ssm_parameter_arns.observability_otlp_headers,
      var.ssm_parameter_arns.observability_otlp_endpoint,
    ]
  }
}

resource "aws_iam_role_policy" "ecs_execution_ssm_permissions" {
  name   = "${var.name_prefix}-ecs-execution-ssm"
  role   = data.aws_iam_role.ecs_execution.name
  policy = data.aws_iam_policy_document.ecs_execution_ssm_permissions_policy.json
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
      var.ssm_parameter_arns.db_master_password,
      var.ssm_parameter_arns.db_migration_url,
      var.ssm_parameter_arns.db_runtime_url,
      var.ssm_parameter_arns.db_replica_url,
    ]
  }
}

resource "aws_iam_role_policy" "cloudshell_operator_ssm_permissions" {
  name   = "${var.name_prefix}-cloudshell-operator-ssm"
  role   = data.aws_iam_role.cloudshell_operator.name
  policy = data.aws_iam_policy_document.cloudshell_operator_ssm_permissions_policy.json
}
