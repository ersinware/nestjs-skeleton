locals {
  name_prefix     = "${var.project}-${var.environment}"
  cloudtrail_name = "${local.name_prefix}-trail"
  cloudtrail_arn  = "arn:aws:cloudtrail:${var.aws_region}:${var.account}:trail/${local.cloudtrail_name}"
}
