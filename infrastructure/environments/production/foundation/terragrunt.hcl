include "root" {
  path   = find_in_parent_folders("root.hcl")
  expose = true
}

locals {
  local_vars = read_terragrunt_config("${get_terragrunt_dir()}/local.hcl")
}

terraform {
  source = "../../../modules/foundation"

  before_hook "ensure_pre_rds_secrets" {
    commands = ["plan", "apply"]
    execute = [
      "${dirname(find_in_parent_folders("root.hcl"))}/script/ensure-ssm-secrets.sh",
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
}

inputs = {
  vpc_cidr                   = "10.0.0.0/16"
  availability_zones         = ["eu-north-1a", "eu-north-1b", "eu-north-1c"]
  alb_subnet_cidrs           = ["10.0.0.0/24", "10.0.1.0/24", "10.0.2.0/24"]
  ecs_subnet_cidrs           = ["10.0.16.0/24", "10.0.17.0/24", "10.0.18.0/24"]
  data_subnet_cidrs          = ["10.0.32.0/24", "10.0.33.0/24", "10.0.34.0/24"]
  app_port                   = 3000
  alert_email                = local.local_vars.locals.alert_email
  monthly_budget_limit_usd   = 100
  cost_anomaly_threshold_usd = 10
}
