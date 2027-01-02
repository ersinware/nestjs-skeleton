include "root" {
  path   = find_in_parent_folders("root.hcl")
  expose = true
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
      region              = "${include.root.locals.viewer_certificate_region}"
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
  project = include.root.locals.project

  # Network
  vpc_name                    = include.root.locals.vpc_name
  subnet_count                = length(include.root.locals.az_suffixes)
  alb_subnet_name_prefix      = include.root.locals.alb_subnet_name_prefix
  ecs_subnet_name_prefix      = include.root.locals.ecs_subnet_name_prefix
  data_subnet_name_prefix     = include.root.locals.data_subnet_name_prefix
  alb_security_group_name     = include.root.locals.alb_security_group_name
  ecs_api_security_group_name = include.root.locals.ecs_api_security_group_name
  valkey_security_group_name  = include.root.locals.valkey_security_group_name
  valkey_port                 = include.root.locals.valkey_port

  # IAM Roles
  ecs_execution_role_name = include.root.locals.ecs_execution_role_name
  ecs_runtime_role_name   = include.root.locals.ecs_runtime_role_name

  # SSM Parameters
  ssm_parameter_arns = include.root.locals.ssm_parameter_arns

  # ECR
  ecr_repository_name = include.root.locals.ecr_repository_name
  image_types = {
    api            = include.root.locals.image_types.api
    otel_collector = include.root.locals.image_types.otel_collector
    fluent_bit     = include.root.locals.image_types.fluent_bit
  }

  # Valkey
  valkey_engine_version = "9.1"
  valkey_node_type      = "cache.t4g.micro"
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
  assets_bucket_name         = include.root.locals.assets_bucket_name
  asset_cors_allowed_origins = jsondecode(get_env("ASSET_CORS_ALLOWED_ORIGINS"))

  # Certificates & CDN
  viewer_certificate_region = include.root.locals.viewer_certificate_region
  cloudflare_zone_id        = get_env("CLOUDFLARE_ZONE_ID")
  api_domain                = get_env("API_DOMAIN")
  assets_domain             = get_env("ASSETS_DOMAIN")

  # ECS
  ecs_cluster_name      = include.root.locals.ecs_cluster_name
  ecs_capacity_provider = include.root.locals.ecs_capacity_provider
  ecs_api_task_family   = include.root.locals.ecs_api_task_family
  ecs_api_service_name  = include.root.locals.ecs_api_service_name
  ecs_log_group_prefix  = include.root.locals.ecs_log_group_prefix

  # Container Images
  publish_images_script_path = include.root.locals.publish_images_script_path
  release_sha                = include.root.locals.release_sha

  # Application Runtime
  otel_collector_address = include.root.locals.api_env_config.otel_collector_address
  api_env = merge(
    include.root.locals.api_env,
    {
      ADMIN_INVITE_URL        = get_env("ADMIN_INVITE_URL")
      INITIAL_ROOT_EMAIL      = get_env("INITIAL_ROOT_EMAIL")
      INITIAL_ROOT_NAME       = get_env("INITIAL_ROOT_NAME")
      USER_ACTIVATION_URL     = get_env("USER_ACTIVATION_URL")
      ADMIN_EMAIL_CONFIRM_URL = get_env("ADMIN_EMAIL_CONFIRM_URL")
      USER_EMAIL_CONFIRM_URL  = get_env("USER_EMAIL_CONFIRM_URL")
      EMAIL_FROM_NAME         = get_env("EMAIL_FROM_NAME")
      EMAIL_FROM_ADDRESS      = get_env("EMAIL_FROM_ADDRESS")
    },
  )
}
