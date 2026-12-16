locals {
  name_prefix = "${var.project}-${var.environment}"
  account_id  = var.account
  region      = var.aws_region
}
