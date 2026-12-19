# VPC
output "vpc_id" {
  description = "ID of the VPC."
  value       = aws_vpc.main.id
}

output "vpc_cidr_block" {
  description = "IPv4 CIDR block of the VPC."
  value       = aws_vpc.main.cidr_block
}

# Subnets
output "alb_subnet_ids" {
  description = "Ordered list of Internal ALB subnet IDs across Availability Zones."
  value       = [for suffix in local.az_suffixes : aws_subnet.alb[suffix].id]
}

output "alb_subnet_cidrs" {
  description = "Ordered list of Internal ALB subnet CIDR blocks (used for TRUST_PROXY configuration)."
  value       = [for suffix in local.az_suffixes : aws_subnet.alb[suffix].cidr_block]
}

output "ecs_subnet_ids" {
  description = "Ordered list of Private ECS subnet IDs across Availability Zones."
  value       = [for suffix in local.az_suffixes : aws_subnet.ecs[suffix].id]
}

output "data_subnet_ids" {
  description = "Ordered list of Isolated Data subnet IDs across Availability Zones."
  value       = [for suffix in local.az_suffixes : aws_subnet.data[suffix].id]
}

# Routing & Endpoints
output "alb_route_table_id" {
  description = "ID of the Internal ALB route table."
  value       = aws_route_table.alb.id
}

output "ecs_route_table_id" {
  description = "ID of the Private ECS route table."
  value       = aws_route_table.ecs.id
}

output "data_route_table_id" {
  description = "ID of the Isolated Data route table."
  value       = aws_route_table.data.id
}

output "nat_gateway_id" {
  description = "ID of the Regional NAT Gateway."
  value       = aws_nat_gateway.regional.id
}

output "s3_vpc_endpoint_id" {
  description = "ID of the S3 Gateway VPC Endpoint."
  value       = aws_vpc_endpoint.s3.id
}

# Security Groups
output "alb_security_group_id" {
  description = "ID of the Internal ALB security group."
  value       = aws_security_group.alb.id
}

output "ecs_api_security_group_id" {
  description = "ID of the ECS API security group."
  value       = aws_security_group.ecs_api.id
}

output "ecs_migration_security_group_id" {
  description = "ID of the ECS migration security group."
  value       = aws_security_group.ecs_migration.id
}

output "cloudshell_operator_security_group_id" {
  description = "ID of the CloudShell operator security group."
  value       = aws_security_group.cloudshell_operator.id
}

output "rds_security_group_id" {
  description = "ID of the RDS PostgreSQL security group."
  value       = aws_security_group.rds.id
}

output "valkey_security_group_id" {
  description = "ID of the ElastiCache for Valkey security group."
  value       = aws_security_group.valkey.id
}
