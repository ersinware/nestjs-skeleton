module "network" {
  source = "./network"

  # Core
  project     = var.project
  environment = var.environment
  aws_region  = var.aws_region

  # VPC & Subnets
  vpc_name                = var.vpc_name
  vpc_cidr                = var.vpc_cidr
  availability_zones      = var.availability_zones
  alb_subnet_name_prefix  = var.alb_subnet_name_prefix
  alb_subnet_cidrs        = var.alb_subnet_cidrs
  ecs_subnet_name_prefix  = var.ecs_subnet_name_prefix
  ecs_subnet_cidrs        = var.ecs_subnet_cidrs
  data_subnet_name_prefix = var.data_subnet_name_prefix
  data_subnet_cidrs       = var.data_subnet_cidrs

  # Security Groups & Ports
  alb_security_group_name     = var.alb_security_group_name
  ecs_api_security_group_name = var.ecs_api_security_group_name
  valkey_security_group_name  = var.valkey_security_group_name
  app_port                    = var.app_port
  postgres_port               = var.postgres_port
  valkey_port                 = var.valkey_port
}

module "secrets_iam" {
  source = "./secrets-iam"

  # Core
  project     = var.project
  environment = var.environment

  # IAM Roles
  ecs_execution_role_name           = var.ecs_execution_role_name
  ecs_migration_execution_role_name = var.ecs_migration_execution_role_name
  cloudshell_operator_role_name     = var.cloudshell_operator_role_name

  # SSM Parameters
  ssm_parameter_arns = var.ssm_parameter_arns
}

module "ecr" {
  source = "./ecr"

  # Repository
  repository_name = var.ecr_repository_name

  # Lifecycle
  ecr_untagged_retention_days  = var.ecr_untagged_retention_days
  ecr_retained_images_per_type = var.ecr_retained_images_per_type
}

module "cloudtrail" {
  source = "./cloudtrail"

  # Core
  account     = var.account
  project     = var.project
  environment = var.environment
  aws_region  = var.aws_region
}

module "budget" {
  source = "./budget"

  # Core
  project     = var.project
  environment = var.environment

  # Alerts & Thresholds
  alert_email                = var.alert_email
  monthly_budget_limit_usd   = var.monthly_budget_limit_usd
  cost_anomaly_threshold_usd = var.cost_anomaly_threshold_usd
}

module "rds" {
  source = "./rds"

  # Core
  project     = var.project
  environment = var.environment

  # Network
  subnet_ids        = module.network.data_subnet_ids
  security_group_id = module.network.rds_security_group_id
  port              = var.postgres_port

  # Engine & Sizing
  engine_version         = var.db_engine_version
  parameter_group_family = var.db_parameter_group_family
  instance_class         = var.db_instance_class
  allocated_storage      = var.db_allocated_storage

  # Credentials
  database_name              = var.db_name
  master_username            = var.db_master_username
  master_password_ssm_arn    = var.ssm_parameter_arns.db_master_password
  master_password_wo_version = var.db_master_password_wo_version

  # Backup & Maintenance
  backup_retention_period      = var.db_backup_retention_period
  preferred_backup_window      = var.db_preferred_backup_window
  preferred_maintenance_window = var.db_preferred_maintenance_window
}

module "ecs" {
  source = "./ecs"

  # Core
  otel_service_name = var.otel_service_name
  environment       = var.environment
  aws_region        = var.aws_region

  # Cluster
  cluster_name = var.ecs_cluster_name

  # IAM Roles
  migration_execution_role_name = var.ecs_migration_execution_role_name
  migration_task_role_name      = var.ecs_migration_role_name

  # Container Images
  ecr_repository_name        = module.ecr.repository_name
  ecr_repository_url         = module.ecr.repository_url
  publish_images_script_path = var.publish_images_script_path
  release_sha                = var.release_sha

  # Migration Task
  migration_task_family    = var.ecs_migration_task_family
  migration_db_url_ssm_arn = var.ssm_parameter_arns.db_migration_url
  loki_host_ssm_arn        = var.ssm_parameter_arns.observability_loki_host
  loki_instance_id_ssm_arn = var.ssm_parameter_arns.observability_loki_instance_id
  loki_token_ssm_arn       = var.ssm_parameter_arns.observability_loki_token
}
