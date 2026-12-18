locals {
  name_prefix           = "${var.project}-${var.environment}"
  az_suffixes           = [for az in var.availability_zones : substr(az, length(az) - 1, 1)]
  vpc_dns_resolver_cidr = "${cidrhost(var.vpc_cidr, 2)}/32"
}
