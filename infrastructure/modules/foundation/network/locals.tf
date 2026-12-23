locals {
  name_prefix = "${var.project}-${var.environment}"
  az_suffixes = [for az in var.availability_zones : substr(az, length(az) - 1, 1)]
}
