module "network" {
  source = "./network"

  account            = var.account
  project            = var.project
  environment        = var.environment
  aws_region         = var.aws_region
  vpc_cidr           = var.vpc_cidr
  availability_zones = var.availability_zones
  alb_subnet_cidrs   = var.alb_subnet_cidrs
  ecs_subnet_cidrs   = var.ecs_subnet_cidrs
  data_subnet_cidrs  = var.data_subnet_cidrs
  app_port           = var.app_port
  postgres_port      = var.postgres_port
  valkey_port        = var.valkey_port
}

module "secrets_iam" {
  source = "./secrets-iam"

  account     = var.account
  project     = var.project
  environment = var.environment
  aws_region  = var.aws_region
}

module "ecr_audit" {
  source = "./ecr-audit"

  account                    = var.account
  project                    = var.project
  environment                = var.environment
  aws_region                 = var.aws_region
  alert_email                = var.alert_email
  monthly_budget_limit_usd   = var.monthly_budget_limit_usd
  cost_anomaly_threshold_usd = var.cost_anomaly_threshold_usd
}
