output "subnet_group_name" {
  description = "Name of the ElastiCache subnet group shared by the Valkey replication groups."
  value       = aws_elasticache_subnet_group.main.name
}

output "stores" {
  description = "Map of Valkey store identifiers, primary endpoints, ports, and parameter group names."
  value = {
    for key, group in aws_elasticache_replication_group.store : key => {
      id                       = group.id
      arn                      = group.arn
      primary_endpoint_address = group.primary_endpoint_address
      port                     = group.port
      parameter_group_name     = aws_elasticache_parameter_group.store[key].name
    }
  }
}
