include "root" {
  path   = find_in_parent_folders("root.hcl")
  expose = true
}

terraform {
  source = "../../../modules/bootstrap"
}

inputs = {
  # Core
  account = include.root.locals.aws_account_id

  # Terraform State
  tfstate_bucket_name  = include.root.locals.state_bucket
  service_state_prefix = dirname(include.root.locals.state_keys.service)

  # GitHub OIDC
  github_repository = get_env("GITHUB_REPOSITORY")

  # IAM Roles
  ecs_db_bootstrap_execution_role_name = include.root.locals.ecs_db_bootstrap_execution_role_name
  ecs_migration_execution_role_name    = include.root.locals.ecs_migration_execution_role_name
  ecs_execution_role_name              = include.root.locals.ecs_execution_role_name
  ecs_migration_role_name              = include.root.locals.ecs_migration_role_name
  ecs_runtime_role_name                = include.root.locals.ecs_runtime_role_name

  # CloudShell Operator
  cloudshell_operator_role_name      = include.root.locals.cloudshell_operator_role_name
  cloudshell_operator_principal_arns = jsondecode(get_env("CLOUDSHELL_OPERATOR_PRINCIPAL_ARNS"))

  # Storage
  assets_bucket_name = include.root.locals.assets_bucket_name

  # Certificates & CDN
  viewer_certificate_region = include.root.locals.viewer_certificate_region

  # ECS
  ecs_cluster_name          = include.root.locals.ecs_cluster_name
  ecs_migration_task_family = include.root.locals.ecs_migration_task_family
  ecs_api_task_family       = include.root.locals.ecs_api_task_family
  ecs_api_service_name      = include.root.locals.ecs_api_service_name
  ecs_log_group_prefix      = include.root.locals.ecs_log_group_prefix

  # Grafana Cloud
  grafana_aws_account_id = get_env("GRAFANA_AWS_ACCOUNT_ID")
  grafana_external_id    = get_env("GRAFANA_EXTERNAL_ID")
}
