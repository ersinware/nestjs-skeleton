locals {
  account_id            = var.account
  name_prefix           = "${var.project}-${var.environment}"
  az_suffixes           = [for az in var.availability_zones : substr(az, length(az) - 1, 1)]
  vpc_dns_resolver_cidr = "${cidrhost(var.vpc_cidr, 2)}/32"

  alb_subnets = {
    for idx, az in var.availability_zones :
    local.az_suffixes[idx] => {
      availability_zone = az
      cidr_block        = var.alb_subnet_cidrs[idx]
      name              = "${local.name_prefix}-alb-subnet-${local.az_suffixes[idx]}"
    }
  }

  ecs_subnets = {
    for idx, az in var.availability_zones :
    local.az_suffixes[idx] => {
      availability_zone = az
      cidr_block        = var.ecs_subnet_cidrs[idx]
      name              = "${local.name_prefix}-ecs-subnet-${local.az_suffixes[idx]}"
    }
  }

  data_subnets = {
    for idx, az in var.availability_zones :
    local.az_suffixes[idx] => {
      availability_zone = az
      cidr_block        = var.data_subnet_cidrs[idx]
      name              = "${local.name_prefix}-data-subnet-${local.az_suffixes[idx]}"
    }
  }
}
