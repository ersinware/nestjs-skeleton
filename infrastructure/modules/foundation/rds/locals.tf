locals {
  name_prefix               = "${var.project}-${var.environment}"
  cluster_identifier        = "${local.name_prefix}-postgres"
  subnet_group_name         = "${local.name_prefix}-rds-subnet-group"
  parameter_group_name      = "${local.name_prefix}-${var.parameter_group_family}"
  final_snapshot_identifier = "${local.cluster_identifier}-final"
}
