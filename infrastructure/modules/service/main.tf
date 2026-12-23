module "valkey" {
  source = "./valkey"

  # Core
  project     = var.project
  environment = var.environment

  # Network
  subnet_ids        = sort(data.aws_subnets.data.ids)
  security_group_id = data.aws_security_group.valkey.id

  # Engine & Sizing
  engine_version         = var.valkey_engine_version
  parameter_group_family = var.valkey_parameter_group_family
  node_type              = var.valkey_node_type

  # Stores
  port   = var.valkey_port
  stores = var.valkey_stores
}

module "storage" {
  source = "./storage"

  # Core
  account     = var.account
  project     = var.project
  environment = var.environment

  # Access & CORS
  ecs_runtime_role_name = data.aws_iam_role.ecs_runtime.name
  cors_allowed_origins  = var.asset_cors_allowed_origins
}

module "certificate" {
  source = "./certificate"

  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
    cloudflare    = cloudflare
  }

  # Certificates & Domains
  cloudflare_zone_id = var.cloudflare_zone_id
  api_domain         = var.api_domain
  assets_domain      = var.assets_domain
}

module "alb" {
  source = "./alb"

  # Core
  project     = var.project
  environment = var.environment

  # Network
  vpc_id            = data.aws_vpc.main.id
  subnet_ids        = sort(data.aws_subnets.alb.ids)
  security_group_id = data.aws_security_group.alb.id

  # TLS
  certificate_arn = module.certificate.api_origin_certificate_arn

  # Target Group
  app_port = var.api_env.PORT
}

module "cdn" {
  source = "./cdn"

  providers = {
    aws        = aws
    cloudflare = cloudflare
  }

  # Core
  project     = var.project
  environment = var.environment

  # Network & ALB
  vpc_id                = data.aws_vpc.main.id
  alb_arn               = module.alb.arn
  alb_dns_name          = module.alb.dns_name
  alb_security_group_id = data.aws_security_group.alb.id

  # Certificates & Domains
  cloudflare_zone_id            = var.cloudflare_zone_id
  api_domain                    = var.api_domain
  assets_domain                 = var.assets_domain
  api_viewer_certificate_arn    = module.certificate.api_viewer_certificate_arn
  assets_viewer_certificate_arn = module.certificate.assets_viewer_certificate_arn

  # Storage
  assets_bucket_id                   = module.storage.bucket_name
  assets_bucket_arn                  = module.storage.bucket_arn
  assets_bucket_regional_domain_name = module.storage.bucket_regional_domain_name
}

moved {
  from = module.storage.aws_s3_bucket_policy.assets
  to   = module.cdn.aws_s3_bucket_policy.assets
}

module "ecs" {
  source = "./ecs"

  # Core
  project     = var.project
  environment = var.environment
  aws_region  = var.aws_region

  # Cluster & Service
  cluster_name    = data.aws_ecs_cluster.main.cluster_name
  cluster_arn     = data.aws_ecs_cluster.main.arn
  api_task_family = var.ecs_api_task_family

  # Network & Load Balancing
  subnet_ids           = sort(data.aws_subnets.ecs.ids)
  security_group_id    = data.aws_security_group.ecs_api.id
  alb_target_group_arn = module.alb.target_group_arn
  alb_listener_arn     = module.alb.listener_arn
  trust_proxy          = join(",", sort([for subnet in data.aws_subnet.alb : subnet.cidr_block]))

  # IAM Roles
  execution_role_arn = data.aws_iam_role.ecs_execution.arn
  task_role_arn      = data.aws_iam_role.ecs_runtime.arn

  # Container Images
  ecr_repository_name        = data.aws_ecr_repository.release.name
  ecr_repository_url         = data.aws_ecr_repository.release.repository_url
  publish_images_script_path = var.publish_images_script_path
  release_sha                = var.release_sha

  # Infrastructure Endpoints
  api_public_url        = "https://${var.api_domain}"
  redis_cache_host      = module.valkey.stores["cache"].primary_endpoint_address
  redis_session_host    = module.valkey.stores["session"].primary_endpoint_address
  redis_rate_limit_host = module.valkey.stores["rate_limit"].primary_endpoint_address
  storage_bucket        = module.storage.bucket_name

  # Application Runtime
  ssm_parameter_arns = var.ssm_parameter_arns
  api_env            = var.api_env
}
