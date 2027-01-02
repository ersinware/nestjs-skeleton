include "root" {
  path   = find_in_parent_folders("root.hcl")
  expose = true
}

locals {
  # Network
  vpc_cidr = "10.0.0.0/16"

  # SSM Parameters
  provision_ssm_secrets_script_path = "${include.root.locals.script_dir}/terraform/provision-ssm-secrets.mjs"
}

terraform {
  source = "../../../modules/foundation"

  before_hook "provision_pre_rds_secrets" {
    commands = ["plan", "apply"]
    execute = [
      local.provision_ssm_secrets_script_path,
      "--mode",
      "pre-rds",
      "--project",
      include.root.locals.project,
      "--environment",
      include.root.locals.environment,
      "--region",
      include.root.locals.aws_region,
    ]
  }

  after_hook "provision_post_rds_secrets" {
    commands = ["apply"]
    execute = [
      "bash",
      "-euo",
      "pipefail",
      "-c",
      <<-EOF
        writer_endpoint="$(terraform output -raw rds_writer_endpoint)"
        reader_endpoint="$(terraform output -raw rds_reader_endpoint)"
        db_port="$(terraform output -raw rds_port)"
        db_name="$(terraform output -raw rds_database_name)"

        "$1" \
          --mode post-rds \
          --project "$2" \
          --environment "$3" \
          --region "$4" \
          --writer-endpoint "$writer_endpoint" \
          --reader-endpoint "$reader_endpoint" \
          --db-name "$db_name" \
          --port "$db_port"
      EOF
      ,
      "_",
      local.provision_ssm_secrets_script_path,
      include.root.locals.project,
      include.root.locals.environment,
      include.root.locals.aws_region,
    ]
  }
}

inputs = {
  # Core
  account = include.root.locals.aws_account_id

  # Network
  vpc_name                          = include.root.locals.vpc_name
  vpc_cidr                          = local.vpc_cidr
  availability_zones                = [for suffix in include.root.locals.az_suffixes : "${include.root.locals.aws_region}${suffix}"]
  alb_subnet_name_prefix            = include.root.locals.alb_subnet_name_prefix
  alb_subnet_cidrs                  = [for index, _ in include.root.locals.az_suffixes : cidrsubnet(local.vpc_cidr, 8, index)]
  ecs_subnet_name_prefix            = include.root.locals.ecs_subnet_name_prefix
  ecs_subnet_cidrs                  = [for index, _ in include.root.locals.az_suffixes : cidrsubnet(local.vpc_cidr, 8, 16 + index)]
  data_subnet_name_prefix           = include.root.locals.data_subnet_name_prefix
  data_subnet_cidrs                 = [for index, _ in include.root.locals.az_suffixes : cidrsubnet(local.vpc_cidr, 8, 32 + index)]
  alb_security_group_name           = include.root.locals.alb_security_group_name
  ecs_migration_security_group_name = include.root.locals.ecs_migration_security_group_name
  ecs_api_security_group_name       = include.root.locals.ecs_api_security_group_name
  valkey_security_group_name        = include.root.locals.valkey_security_group_name
  app_port                          = include.root.locals.api_env.PORT
  postgres_port                     = 5432
  valkey_port                       = include.root.locals.valkey_port

  # IAM Roles
  ecs_db_bootstrap_execution_role_name = include.root.locals.ecs_db_bootstrap_execution_role_name
  ecs_migration_execution_role_name    = include.root.locals.ecs_migration_execution_role_name
  ecs_execution_role_name              = include.root.locals.ecs_execution_role_name
  ecs_migration_role_name              = include.root.locals.ecs_migration_role_name
  cloudshell_operator_role_name        = include.root.locals.cloudshell_operator_role_name

  # SSM Parameters
  ssm_parameter_arns = include.root.locals.ssm_parameter_arns

  # ECR
  ecr_repository_name          = include.root.locals.ecr_repository_name
  image_types                  = include.root.locals.image_types
  ecr_untagged_retention_days  = 7
  ecr_retained_images_per_type = 4

  # Budget
  alert_email                = get_env("ALERT_EMAIL")
  monthly_budget_limit_usd   = 20
  cost_anomaly_threshold_usd = 10

  # RDS PostgreSQL
  db_engine_version               = "18.7"
  db_instance_class               = "db.c6gd.medium"
  db_allocated_storage            = 20
  db_name                         = "app"
  db_master_username              = "rds_admin"
  db_master_password_wo_version   = 1
  db_backup_retention_period      = 7
  db_preferred_backup_window      = "01:00-01:30"
  db_preferred_maintenance_window = "sun:03:00-sun:04:00"

  # ECS
  ecs_cluster_name             = include.root.locals.ecs_cluster_name
  ecs_capacity_provider        = include.root.locals.ecs_capacity_provider
  ecs_db_bootstrap_task_family = include.root.locals.ecs_db_bootstrap_task_family
  ecs_migration_task_family    = include.root.locals.ecs_migration_task_family
  ecs_log_group_prefix         = include.root.locals.ecs_log_group_prefix
  otel_service_name            = include.root.locals.api_env.OTEL_SERVICE_NAME

  # Container Images
  publish_images_script_path = include.root.locals.publish_images_script_path
  release_sha                = include.root.locals.release_sha
}
