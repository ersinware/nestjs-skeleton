# Valkey
output "valkey_subnet_group_name" {
  description = "Name of the ElastiCache subnet group shared by the Valkey replication groups."
  value       = module.valkey.subnet_group_name
}

output "valkey_stores" {
  description = "Map of Valkey store identifiers, primary endpoints, ports, and parameter group names."
  value       = module.valkey.stores
}

# Storage
output "asset_bucket_name" {
  description = "Name of the private S3 Standard asset bucket."
  value       = module.storage.bucket_name
}

output "asset_bucket_arn" {
  description = "ARN of the private S3 Standard asset bucket."
  value       = module.storage.bucket_arn
}

output "asset_bucket_regional_domain_name" {
  description = "Regional domain name of the private S3 Standard asset bucket."
  value       = module.storage.bucket_regional_domain_name
}
