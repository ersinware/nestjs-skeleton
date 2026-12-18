locals {
  name_prefix       = "${var.project}-${var.environment}"
  subnet_group_name = "${local.name_prefix}-valkey-subnet-group"

  stores = {
    for key, store in var.stores : key => merge(store, {
      replication_group_id = "${local.name_prefix}-${store.id_suffix}"
      parameter_group_name = "${local.name_prefix}-valkey-${store.id_suffix}-pg"
    })
  }
}

resource "aws_elasticache_subnet_group" "main" {
  name        = local.subnet_group_name
  description = "Isolated data subnets for ${local.name_prefix} ElastiCache for Valkey replication groups."
  subnet_ids  = var.subnet_ids

  tags = {
    Name = local.subnet_group_name
  }
}

resource "aws_elasticache_parameter_group" "store" {
  for_each = local.stores

  name        = each.value.parameter_group_name
  family      = var.parameter_group_family
  description = "Valkey parameter group for ${each.value.replication_group_id} (${each.value.maxmemory_policy})."

  parameter {
    name  = "reserved-memory-percent"
    value = "50"
  }

  parameter {
    name  = "maxmemory-policy"
    value = each.value.maxmemory_policy
  }

  tags = {
    Name = each.value.parameter_group_name
  }
}

resource "aws_elasticache_replication_group" "store" {
  for_each = local.stores

  replication_group_id       = each.value.replication_group_id
  description                = each.value.description
  engine                     = "valkey"
  engine_version             = var.engine_version
  node_type                  = var.node_type
  port                       = var.port
  num_cache_clusters         = 2
  multi_az_enabled           = true
  automatic_failover_enabled = true
  parameter_group_name       = aws_elasticache_parameter_group.store[each.key].name
  subnet_group_name          = aws_elasticache_subnet_group.main.name
  security_group_ids         = [var.security_group_id]
  at_rest_encryption_enabled = true
  transit_encryption_enabled = false
  auto_minor_version_upgrade = true
  apply_immediately          = false
  snapshot_retention_limit   = each.value.snapshot_retention_limit
  snapshot_window            = each.value.snapshot_window
  maintenance_window         = each.value.maintenance_window

  tags = {
    Name = each.value.replication_group_id
  }
}
