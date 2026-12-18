module "valkey" {
  source = "./valkey"

  account                = var.account
  project                = var.project
  environment            = var.environment
  aws_region             = var.aws_region
  subnet_ids             = sort(data.aws_subnets.data.ids)
  security_group_id      = data.aws_security_group.valkey.id
  engine_version         = var.valkey_engine_version
  parameter_group_family = var.valkey_parameter_group_family
  node_type              = var.valkey_node_type
  port                   = var.valkey_port
  stores                 = var.valkey_stores
}

module "storage" {
  source = "./storage"

  account               = var.account
  project               = var.project
  environment           = var.environment
  ecs_runtime_role_name = data.aws_iam_role.ecs_runtime.name
  cors_allowed_origins  = var.asset_cors_allowed_origins
}
