# Valkey
output "valkey_subnet_group_name" {
  description = "Name of the ElastiCache subnet group shared by the Valkey replication groups."
  value       = module.valkey.subnet_group_name
}

output "valkey_stores" {
  description = "Map of Valkey store identifiers, primary endpoints, ports, and parameter group names."
  value       = module.valkey.stores
}
