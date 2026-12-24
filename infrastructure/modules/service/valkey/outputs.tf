# Stores
output "stores" {
  description = "Map of Valkey store primary endpoints consumed by the ECS API task."
  value = {
    for key, group in aws_elasticache_replication_group.store : key => {
      primary_endpoint_address = group.primary_endpoint_address
    }
  }
}
