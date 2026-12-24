locals {
  engine                 = "postgres"
  cluster_identifier     = "${var.name_prefix}-postgres"
  subnet_group_name      = "${var.name_prefix}-rds-subnet-group"
  parameter_group_family = "${local.engine}${split(".", var.engine_version)[0]}"
  parameter_group_name   = "${var.name_prefix}-${local.parameter_group_family}"
}

ephemeral "aws_ssm_parameter" "db_master_password" {
  arn             = var.master_password_ssm_arn
  with_decryption = true
}

resource "aws_db_subnet_group" "main" {
  name        = local.subnet_group_name
  description = "Isolated data subnets for ${var.name_prefix} PostgreSQL Multi-AZ DB Cluster."
  subnet_ids  = var.subnet_ids

  tags = {
    Name = local.subnet_group_name
  }
}

resource "aws_rds_cluster_parameter_group" "main" {
  name        = local.parameter_group_name
  family      = local.parameter_group_family
  description = "Cluster parameter group for ${var.name_prefix} PostgreSQL Multi-AZ DB Cluster."

  # Private VPC-only connectivity without in-cluster TLS; rds.force_ssl is static.
  parameter {
    name         = "rds.force_ssl"
    value        = "0"
    apply_method = "pending-reboot"
  }

  tags = {
    Name = local.parameter_group_name
  }
}

resource "aws_rds_cluster" "main" {
  cluster_identifier              = local.cluster_identifier
  engine                          = local.engine
  engine_version                  = var.engine_version
  allow_major_version_upgrade     = false
  db_cluster_instance_class       = var.instance_class
  storage_type                    = "gp3"
  allocated_storage               = var.allocated_storage
  database_name                   = var.database_name
  master_username                 = var.master_username
  master_password_wo              = ephemeral.aws_ssm_parameter.db_master_password.value
  master_password_wo_version      = var.master_password_wo_version
  port                            = var.port
  db_subnet_group_name            = aws_db_subnet_group.main.name
  db_cluster_parameter_group_name = aws_rds_cluster_parameter_group.main.name
  vpc_security_group_ids          = [var.security_group_id]
  storage_encrypted               = true
  deletion_protection             = true
  backup_retention_period         = var.backup_retention_period
  preferred_backup_window         = var.preferred_backup_window
  preferred_maintenance_window    = var.preferred_maintenance_window
  apply_immediately               = false
  skip_final_snapshot             = false
  final_snapshot_identifier       = "${local.cluster_identifier}-final"
  copy_tags_to_snapshot           = true

  tags = {
    Name = local.cluster_identifier
  }

  # AWS automatically assigns baseline gp3 IOPS (3000) when allocated_storage < 400 GiB
  # and rejects explicit iops in CreateDBCluster/ModifyDBCluster, causing perpetual drift without this.
  lifecycle {
    ignore_changes = [iops]
  }
}
