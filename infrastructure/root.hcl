locals {
  # Core
  api_env_config = read_terragrunt_config(find_in_parent_folders("api-env.hcl")).locals
  api_env        = local.api_env_config.api_env
  aws_account_id = get_env("AWS_ACCOUNT_ID")
  project        = "nestjs-skeleton"
  environment    = local.api_env.NODE_ENV
  aws_region     = get_env("AWS_REGION")
  name_prefix    = "${local.project}-${local.environment}"

  # Terraform State
  state_bucket = "${local.name_prefix}-tfstate-${local.aws_account_id}"
  state_keys = {
    for layer in ["bootstrap", "foundation", "service"] : layer => "${layer}/terraform.tfstate"
  }

  # Network
  vpc_name                          = "${local.name_prefix}-vpc"
  az_suffixes                       = ["a", "b", "c"]
  alb_subnet_name_prefix            = "${local.name_prefix}-alb-subnet-"
  ecs_subnet_name_prefix            = "${local.name_prefix}-ecs-subnet-"
  data_subnet_name_prefix           = "${local.name_prefix}-data-subnet-"
  alb_security_group_name           = "${local.name_prefix}-alb-sg"
  ecs_migration_security_group_name = "${local.name_prefix}-ecs-migration-sg"
  ecs_api_security_group_name       = "${local.name_prefix}-ecs-api-sg"
  valkey_security_group_name        = "${local.name_prefix}-valkey-sg"
  valkey_port                       = local.api_env_config.valkey_port

  # IAM Roles
  ecs_db_bootstrap_execution_role_name = "${local.name_prefix}-ecs-db-bootstrap-execution-role"
  ecs_migration_execution_role_name    = "${local.name_prefix}-ecs-migration-execution-role"
  ecs_execution_role_name              = "${local.name_prefix}-ecs-execution-role"
  ecs_migration_role_name              = "${local.name_prefix}-ecs-migration-role"
  ecs_runtime_role_name                = "${local.name_prefix}-ecs-runtime-role"
  cloudshell_operator_role_name        = "${local.name_prefix}-cloudshell-operator-role"

  # SSM Parameters
  ssm_parameter_arns = {
    for key, suffix in jsondecode(file("${get_parent_terragrunt_dir("root")}/ssm-parameters.json")) :
    key => "arn:aws:ssm:${local.aws_region}:${local.aws_account_id}:parameter/${local.project}/${local.environment}/${suffix}"
  }

  # ECR
  ecr_repository_name = "${local.name_prefix}-release"
  image_types         = jsondecode(file("${get_parent_terragrunt_dir("root")}/config.json")).images

  # Storage
  assets_bucket_name = "${local.name_prefix}-assets-${local.aws_account_id}"

  # Certificates & CDN
  viewer_certificate_region = "us-east-1"

  # ECS
  ecs_cluster_name             = "${local.name_prefix}-cluster"
  ecs_capacity_provider        = "FARGATE"
  ecs_db_bootstrap_task_family = "${local.name_prefix}-db-bootstrap"
  ecs_migration_task_family    = "${local.name_prefix}-migration"
  ecs_api_task_family          = "${local.name_prefix}-api"
  ecs_api_service_name         = "${local.name_prefix}-api"
  ecs_log_group_prefix         = "/ecs/${local.name_prefix}-"

  # Deployment Scripts
  script_dir = "${get_parent_terragrunt_dir("root")}/script"

  # Container Images
  publish_images_script_path = "${local.script_dir}/deploy/publish-ecr-images.mjs"
  release_sha                = get_env("RELEASE_SHA", trimspace(run_cmd("--terragrunt-quiet", "git", "rev-parse", "HEAD")))
}

remote_state {
  backend = "s3"

  generate = {
    path      = "backend.tf"
    if_exists = "overwrite_terragrunt"
  }

  config = {
    bucket                = local.state_bucket
    key                   = local.state_keys[trimprefix(path_relative_to_include(), "environments/${local.environment}/")]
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
  # Core
  environment = local.environment
  aws_region  = local.aws_region
  name_prefix = local.name_prefix
}
