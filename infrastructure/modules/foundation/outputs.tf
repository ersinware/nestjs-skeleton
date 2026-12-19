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

# ECR
output "ecr_repository_name" {
  description = "Name of the release ECR repository."
  value       = module.ecr.repository_name
}

output "ecr_repository_arn" {
  description = "ARN of the release ECR repository."
  value       = module.ecr.repository_arn
}

output "ecr_repository_url" {
  description = "URL of the release ECR repository."
  value       = module.ecr.repository_url
}

# CloudTrail
output "cloudtrail_arn" {
  description = "ARN of the multi-region management-events CloudTrail."
  value       = module.cloudtrail.trail_arn
}

output "cloudtrail_bucket_name" {
  description = "Name of the S3 bucket storing CloudTrail audit logs."
  value       = module.cloudtrail.bucket_name
}

# Budget
output "monthly_budget_name" {
  description = "Name of the monthly AWS cost budget."
  value       = module.budget.monthly_budget_name
}

output "cost_anomaly_monitor_arn" {
  description = "ARN of the AWS Cost Anomaly Detection monitor."
  value       = module.budget.cost_anomaly_monitor_arn
}

# RDS PostgreSQL
output "rds_cluster_id" {
  description = "Identifier of the RDS PostgreSQL Multi-AZ DB Cluster."
  value       = module.rds.cluster_id
}

output "rds_cluster_arn" {
  description = "ARN of the RDS PostgreSQL Multi-AZ DB Cluster."
  value       = module.rds.cluster_arn
}

output "rds_writer_endpoint" {
  description = "Writer endpoint of the RDS PostgreSQL Multi-AZ DB Cluster."
  value       = module.rds.writer_endpoint
}

output "rds_reader_endpoint" {
  description = "Reader endpoint of the RDS PostgreSQL Multi-AZ DB Cluster."
  value       = module.rds.reader_endpoint
}

output "rds_port" {
  description = "TCP port on which the RDS PostgreSQL cluster accepts connections."
  value       = module.rds.port
}

output "rds_database_name" {
  description = "Initial application database name on the RDS PostgreSQL cluster."
  value       = module.rds.database_name
}

output "rds_master_username" {
  description = "Master username of the RDS PostgreSQL cluster."
  value       = module.rds.master_username
}

output "rds_parameter_group_name" {
  description = "Name of the RDS DB cluster parameter group."
  value       = module.rds.parameter_group_name
}

output "rds_subnet_group_name" {
  description = "Name of the RDS DB subnet group."
  value       = module.rds.subnet_group_name
}

# ECS
output "ecs_cluster_name" {
  description = "Name of the ECS cluster."
  value       = module.ecs.cluster_name
}

output "ecs_cluster_arn" {
  description = "ARN of the ECS cluster."
  value       = module.ecs.cluster_arn
}

output "migration_task_definition_arn" {
  description = "Full ARN (including revision) of the standalone ECS Migration task definition."
  value       = module.ecs.migration_task_definition_arn
}

output "migration_task_definition_family" {
  description = "Family name of the standalone ECS Migration task definition."
  value       = module.ecs.migration_task_definition_family
}
