include "root" {
  path   = find_in_parent_folders("root.hcl")
  expose = true
}

locals {
  local_vars                        = read_terragrunt_config("${get_terragrunt_dir()}/local.hcl")
  provision_ssm_secrets_script_path = "${dirname(find_in_parent_folders("root.hcl"))}/script/provision-ssm-secrets.mjs"
  post_rds_hook_cmd                 = <<-EOF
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
      local.post_rds_hook_cmd,
      "_",
      local.provision_ssm_secrets_script_path,
      include.root.locals.project,
      include.root.locals.environment,
      include.root.locals.aws_region,
    ]
  }
}

inputs = {
  vpc_cidr                        = "10.0.0.0/16"
  availability_zones              = ["eu-north-1a", "eu-north-1b", "eu-north-1c"]
  alb_subnet_cidrs                = ["10.0.0.0/24", "10.0.1.0/24", "10.0.2.0/24"]
  ecs_subnet_cidrs                = ["10.0.16.0/24", "10.0.17.0/24", "10.0.18.0/24"]
  data_subnet_cidrs               = ["10.0.32.0/24", "10.0.33.0/24", "10.0.34.0/24"]
  app_port                        = 3000
  ecr_untagged_retention_days     = 7
  ecr_retained_images_per_type    = 4
  alert_email                     = local.local_vars.locals.alert_email
  monthly_budget_limit_usd        = 20
  cost_anomaly_threshold_usd      = 10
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
}
