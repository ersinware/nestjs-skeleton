include "root" {
  path   = find_in_parent_folders("root.hcl")
  expose = true
}

locals {
  env = read_terragrunt_config("${get_terragrunt_dir()}/local.hcl").locals
}

terraform {
  source = "../../../modules/bootstrap"
}

inputs = {
  # Core
  aws_region = include.root.locals.aws_region

  # Terraform State
  tfstate_bucket_name = include.root.locals.state_bucket

  # GitHub OIDC
  github_repository  = local.env.github_repository
  github_environment = include.root.locals.environment

  # ECS Task Roles
  ecs_execution_role_name           = include.root.locals.ecs_execution_role_name
  ecs_migration_execution_role_name = include.root.locals.ecs_migration_execution_role_name
  ecs_runtime_role_name             = include.root.locals.ecs_runtime_role_name
  ecs_migration_role_name           = include.root.locals.ecs_migration_role_name

  # ECS
  ecs_cluster_name          = include.root.locals.ecs_cluster_name
  ecs_api_task_family       = include.root.locals.ecs_api_task_family
  ecs_migration_task_family = include.root.locals.ecs_migration_task_family

  # CloudShell Operator
  cloudshell_operator_role_name      = include.root.locals.cloudshell_operator_role_name
  cloudshell_operator_principal_arns = local.env.cloudshell_operator_principal_arns

  # Grafana Cloud
  grafana_aws_account_id = local.env.grafana_aws_account_id
  grafana_external_id    = local.env.grafana_external_id
}
