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

module "ecr" {
  source = "./ecr"

  account                      = var.account
  project                      = var.project
  environment                  = var.environment
  ecr_untagged_retention_days  = var.ecr_untagged_retention_days
  ecr_retained_images_per_type = var.ecr_retained_images_per_type
}

module "cloudtrail" {
  source = "./cloudtrail"

  account     = var.account
  project     = var.project
  environment = var.environment
  aws_region  = var.aws_region
}

module "budget" {
  source = "./budget"

  account                    = var.account
  project                    = var.project
  environment                = var.environment
  alert_email                = var.alert_email
  monthly_budget_limit_usd   = var.monthly_budget_limit_usd
  cost_anomaly_threshold_usd = var.cost_anomaly_threshold_usd
}

module "rds" {
  source = "./rds"

  account                      = var.account
  project                      = var.project
  environment                  = var.environment
  aws_region                   = var.aws_region
  subnet_ids                   = module.network.data_subnet_ids
  security_group_id            = module.network.rds_security_group_id
  master_password_ssm_arn      = module.secrets_iam.ssm_parameter_arns.db_master_password
  port                         = var.postgres_port
  engine_version               = var.db_engine_version
  parameter_group_family       = var.db_parameter_group_family
  instance_class               = var.db_instance_class
  allocated_storage            = var.db_allocated_storage
  database_name                = var.db_name
  master_username              = var.db_master_username
  master_password_wo_version   = var.db_master_password_wo_version
  backup_retention_period      = var.db_backup_retention_period
  preferred_backup_window      = var.db_preferred_backup_window
  preferred_maintenance_window = var.db_preferred_maintenance_window
}
