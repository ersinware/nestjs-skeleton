include "root" {
  path   = find_in_parent_folders("root.hcl")
  expose = true
}

locals {
  env = read_terragrunt_config("${get_terragrunt_dir()}/local.hcl").locals
}

terraform {
  source = "../../../modules/service"
}

generate "service_versions" {
  path      = "versions_override.tf"
  if_exists = "overwrite_terragrunt"

  contents = <<-EOF
    terraform {
      required_providers {
        cloudflare = {
          source  = "cloudflare/cloudflare"
          version = "~> 5.30"
        }
      }
    }
  EOF
}

generate "service_providers" {
  path      = "service_providers.tf"
  if_exists = "overwrite_terragrunt"

  contents = <<-EOF
    provider "aws" {
      alias               = "us_east_1"
      region              = "us-east-1"
      allowed_account_ids = ["${include.root.locals.aws_account_id}"]

      default_tags {
        tags = {
          Project     = "${include.root.locals.project}"
          Environment = "${include.root.locals.environment}"
        }
      }
    }

    provider "cloudflare" {}
  EOF
}

inputs = {
  # Core
  aws_region = include.root.locals.aws_region

  # Cross-Layer Discovery
  vpc_name                    = include.root.locals.vpc_name
  alb_subnet_name_prefix      = include.root.locals.alb_subnet_name_prefix
  ecs_subnet_name_prefix      = include.root.locals.ecs_subnet_name_prefix
  data_subnet_name_prefix     = include.root.locals.data_subnet_name_prefix
  alb_security_group_name     = include.root.locals.alb_security_group_name
  ecs_api_security_group_name = include.root.locals.ecs_api_security_group_name
  valkey_security_group_name  = include.root.locals.valkey_security_group_name
  ecs_cluster_name            = include.root.locals.ecs_cluster_name
  ecs_execution_role_name     = include.root.locals.ecs_execution_role_name
  ecs_runtime_role_name       = include.root.locals.ecs_runtime_role_name
  ecr_repository_name         = include.root.locals.ecr_repository_name

  # Valkey
  valkey_engine_version         = "9.1"
  valkey_parameter_group_family = "valkey9"
  valkey_node_type              = "cache.t4g.micro"
  valkey_port                   = include.root.locals.valkey_port
  valkey_stores = {
    cache = {
      id_suffix                = "cache"
      description              = "ElastiCache for Valkey cache store (allkeys-lru, ephemeral)."
      maxmemory_policy         = "allkeys-lru"
      snapshot_retention_limit = 0
      snapshot_window          = null
      maintenance_window       = "sun:06:00-sun:07:00"
    }
    session = {
      id_suffix                = "session"
      description              = "ElastiCache for Valkey session store (noeviction, daily snapshot)."
      maxmemory_policy         = "noeviction"
      snapshot_retention_limit = 7
      snapshot_window          = "01:30-02:30"
      maintenance_window       = "sun:04:00-sun:05:00"
    }
    rate_limit = {
      id_suffix                = "rate-limit"
      description              = "ElastiCache for Valkey rate-limit store (noeviction, daily snapshot)."
      maxmemory_policy         = "noeviction"
      snapshot_retention_limit = 7
      snapshot_window          = "02:30-03:30"
      maintenance_window       = "sun:05:00-sun:06:00"
    }
  }

  # Storage
  asset_cors_allowed_origins = local.env.asset_cors_allowed_origins

  # Certificates & CDN
  cloudflare_zone_id = local.env.cloudflare_zone_id
  api_domain         = local.env.api_domain
  assets_domain      = local.env.assets_domain

  # ECS & API
  ecs_api_task_family        = include.root.locals.ecs_api_task_family
  publish_images_script_path = "${dirname(find_in_parent_folders("root.hcl"))}/script/publish-ecr-images.mjs"
  release_sha                = get_env("RELEASE_SHA", trimspace(run_cmd("--terragrunt-quiet", "git", "rev-parse", "HEAD")))
  ssm_parameter_arns         = include.root.locals.ssm_parameter_arns
  api_env                    = merge(include.root.locals.api_env, local.env.api_env)
}
