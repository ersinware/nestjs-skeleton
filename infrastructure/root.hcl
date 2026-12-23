locals {
  # Core
  project        = "nestjs-skeleton"
  env            = read_terragrunt_config(find_in_parent_folders("env.local.hcl")).locals
  api_env_config = read_terragrunt_config(find_in_parent_folders("api-env.hcl")).locals
  api_env        = local.api_env_config.api_env
  environment    = local.api_env.NODE_ENV
  aws_account_id = local.env.aws_account_id
  aws_region     = local.env.aws_region
  name_prefix    = "${local.project}-${local.environment}"

  # Terraform State
  state_bucket = "${local.name_prefix}-tfstate-${local.aws_account_id}"

  # Network
  vpc_name                    = "${local.name_prefix}-vpc"
  alb_subnet_name_prefix      = "${local.name_prefix}-alb-subnet"
  ecs_subnet_name_prefix      = "${local.name_prefix}-ecs-subnet"
  data_subnet_name_prefix     = "${local.name_prefix}-data-subnet"
  alb_security_group_name     = "${local.name_prefix}-alb-sg"
  ecs_api_security_group_name = "${local.name_prefix}-ecs-api-sg"
  valkey_security_group_name  = "${local.name_prefix}-valkey-sg"
  valkey_port                 = local.api_env_config.valkey_port

  # ECR
  ecr_repository_name = "${local.name_prefix}-release"

  # IAM
  ecs_execution_role_name           = "${local.name_prefix}-ecs-execution-role"
  ecs_migration_execution_role_name = "${local.name_prefix}-ecs-migration-execution-role"
  ecs_runtime_role_name             = "${local.name_prefix}-ecs-runtime-role"
  ecs_migration_role_name           = "${local.name_prefix}-ecs-migration-role"
  cloudshell_operator_role_name     = "${local.name_prefix}-cloudshell-operator-role"

  # ECS
  ecs_cluster_name          = "${local.name_prefix}-cluster"
  ecs_api_task_family       = "${local.name_prefix}-api"
  ecs_migration_task_family = "${local.name_prefix}-migration"

  # SSM Parameters
  ssm_parameter_arns = {
    for key, suffix in jsondecode(file("${get_parent_terragrunt_dir("root")}/ssm-parameters.json")) :
    key => "arn:aws:ssm:${local.aws_region}:${local.aws_account_id}:parameter/${local.project}/${local.environment}/${suffix}"
  }
}

remote_state {
  backend = "s3"

  generate = {
    path      = "backend.tf"
    if_exists = "overwrite_terragrunt"
  }

  config = {
    bucket                = local.state_bucket
    key                   = "${trimprefix(path_relative_to_include(), "environments/${local.environment}/")}/terraform.tfstate"
    region                = local.aws_region
    encrypt               = true
    use_lockfile          = true
    disable_bucket_update = true
  }
}

generate "versions" {
  path      = "versions.tf"
  if_exists = "overwrite_terragrunt"

  contents = <<-EOF
    terraform {
      required_version = ">= 1.17, < 2.0"

      required_providers {
        aws = {
          source  = "hashicorp/aws"
          version = "~> 6.75"
        }
      }
    }
  EOF
}

generate "provider" {
  path      = "provider.tf"
  if_exists = "overwrite_terragrunt"

  contents = <<-EOF
    provider "aws" {
      region              = "${local.aws_region}"
      allowed_account_ids = ["${local.aws_account_id}"]

      default_tags {
        tags = {
          Project     = "${local.project}"
          Environment = "${local.environment}"
        }
      }
    }
  EOF
}

inputs = {
  account     = local.aws_account_id
  project     = local.project
  environment = local.environment
}
