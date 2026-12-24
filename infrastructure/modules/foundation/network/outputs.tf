# Subnets
output "data_subnet_ids" {
  description = "Ordered list of Isolated Data subnet IDs across Availability Zones."
  value       = [for suffix in local.az_suffixes : aws_subnet.data[suffix].id]
}

# Security Groups
output "rds_security_group_id" {
  description = "ID of the RDS PostgreSQL security group."
  value       = aws_security_group.rds.id
}
