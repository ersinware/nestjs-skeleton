# Network
output "vpc_id" {
  description = "ID of the VPC."
  value       = module.network.vpc_id
}

output "vpc_cidr_block" {
  description = "IPv4 CIDR block of the VPC."
  value       = module.network.vpc_cidr_block
}

output "alb_subnet_ids" {
  description = "Ordered list of Internal ALB subnet IDs across Availability Zones."
  value       = module.network.alb_subnet_ids
}

output "alb_subnet_cidrs" {
  description = "Ordered list of Internal ALB subnet CIDR blocks (used for TRUST_PROXY configuration)."
  value       = module.network.alb_subnet_cidrs
}

output "ecs_subnet_ids" {
  description = "Ordered list of Private ECS subnet IDs across Availability Zones."
  value       = module.network.ecs_subnet_ids
}

output "data_subnet_ids" {
  description = "Ordered list of Isolated Data subnet IDs across Availability Zones."
  value       = module.network.data_subnet_ids
}

output "alb_route_table_id" {
  description = "ID of the Internal ALB route table."
  value       = module.network.alb_route_table_id
}

output "ecs_route_table_id" {
  description = "ID of the Private ECS route table."
  value       = module.network.ecs_route_table_id
}

output "data_route_table_id" {
  description = "ID of the Isolated Data route table."
  value       = module.network.data_route_table_id
}

output "nat_gateway_id" {
  description = "ID of the Regional NAT Gateway."
  value       = module.network.nat_gateway_id
}

output "s3_vpc_endpoint_id" {
  description = "ID of the S3 Gateway VPC Endpoint."
  value       = module.network.s3_vpc_endpoint_id
}

output "alb_security_group_id" {
  description = "ID of the Internal ALB security group."
  value       = module.network.alb_security_group_id
}

output "ecs_api_security_group_id" {
  description = "ID of the ECS API security group."
  value       = module.network.ecs_api_security_group_id
}

output "ecs_migration_security_group_id" {
  description = "ID of the ECS migration security group."
  value       = module.network.ecs_migration_security_group_id
}

output "cloudshell_operator_security_group_id" {
  description = "ID of the CloudShell operator security group."
  value       = module.network.cloudshell_operator_security_group_id
}

output "rds_security_group_id" {
  description = "ID of the RDS PostgreSQL security group."
  value       = module.network.rds_security_group_id
}

output "valkey_security_group_id" {
  description = "ID of the ElastiCache for Valkey security group."
  value       = module.network.valkey_security_group_id
}

# Secrets & IAM
output "ssm_parameter_paths" {
  description = "Map of logical parameter keys to SSM Parameter Store paths."
  value       = module.secrets_iam.ssm_parameter_paths
}

output "ssm_parameter_arns" {
  description = "Map of logical parameter keys to SSM Parameter Store ARNs."
  value       = module.secrets_iam.ssm_parameter_arns
}
