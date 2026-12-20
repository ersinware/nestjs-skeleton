include "root" {
  path   = find_in_parent_folders("root.hcl")
  expose = true
}

locals {
  env                               = read_terragrunt_config("${get_terragrunt_dir()}/local.hcl").locals
  infrastructure_dir                = dirname(find_in_parent_folders("root.hcl"))
  provision_ssm_secrets_script_path = "${local.infrastructure_dir}/script/provision-ssm-secrets.mjs"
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
        db_name="$(terraform output -raw rds_database_name)"
        db_port="$(terraform output -raw rds_port)"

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
  aws_region = include.root.locals.aws_region

  # Network
  vpc_name                    = include.root.locals.vpc_name
  vpc_cidr                    = "10.0.0.0/16"
  availability_zones          = ["eu-north-1a", "eu-north-1b", "eu-north-1c"]
  alb_subnet_name_prefix      = include.root.locals.alb_subnet_name_prefix
  alb_subnet_cidrs            = ["10.0.0.0/24", "10.0.1.0/24", "10.0.2.0/24"]
  ecs_subnet_name_prefix      = include.root.locals.ecs_subnet_name_prefix
  ecs_subnet_cidrs            = ["10.0.16.0/24", "10.0.17.0/24", "10.0.18.0/24"]
  data_subnet_name_prefix     = include.root.locals.data_subnet_name_prefix
  data_subnet_cidrs           = ["10.0.32.0/24", "10.0.33.0/24", "10.0.34.0/24"]
  alb_security_group_name     = include.root.locals.alb_security_group_name
  ecs_api_security_group_name = include.root.locals.ecs_api_security_group_name
  valkey_security_group_name  = include.root.locals.valkey_security_group_name
  app_port                    = include.root.locals.api_env.PORT
  postgres_port               = 5432
  valkey_port                 = include.root.locals.valkey_port

  # Secrets & IAM
  ecs_execution_role_name           = include.root.locals.ecs_execution_role_name
  ecs_migration_execution_role_name = include.root.locals.ecs_migration_execution_role_name
  cloudshell_operator_role_name     = include.root.locals.cloudshell_operator_role_name
  ssm_parameter_arns                = include.root.locals.ssm_parameter_arns

  # ECR
  ecr_repository_name          = include.root.locals.ecr_repository_name
  ecr_untagged_retention_days  = 7
  ecr_retained_images_per_type = 4

  # Budget
  alert_email                = local.env.alert_email
  monthly_budget_limit_usd   = 20
  cost_anomaly_threshold_usd = 10

  # RDS PostgreSQL
  db_engine_version               = "18.7"
  db_parameter_group_family       = "postgres18"
  db_instance_class               = "db.c6gd.medium"
  db_allocated_storage            = 20
  db_name                         = "app"
  db_master_username              = "rds_admin"
  db_master_password_wo_version   = 1
  db_backup_retention_period      = 7
  db_preferred_backup_window      = "01:00-01:30"
  db_preferred_maintenance_window = "sun:03:00-sun:04:00"

  # ECS
  ecs_cluster_name           = include.root.locals.ecs_cluster_name
  ecs_migration_role_name    = include.root.locals.ecs_migration_role_name
  publish_images_script_path = "${local.infrastructure_dir}/script/publish-ecr-images.mjs"
  release_sha                = get_env("RELEASE_SHA", trimspace(run_cmd("--terragrunt-quiet", "git", "rev-parse", "HEAD")))
  ecs_migration_task_family  = include.root.locals.ecs_migration_task_family
  otel_service_name          = include.root.locals.api_env.OTEL_SERVICE_NAME
}
