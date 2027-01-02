# Core
variable "account" {
  description = "Target 12-digit AWS account ID."
  type        = string
}

variable "environment" {
  description = "Target deployment environment name."
  type        = string
}

variable "aws_region" {
  description = "AWS region for foundation resources."
  type        = string
}

variable "name_prefix" {
  description = "Project and environment prefix for AWS resource names."
  type        = string
}

# Network
variable "vpc_name" {
  description = "VPC Name tag shared across layers."
  type        = string
}

variable "vpc_cidr" {
  description = "IPv4 CIDR block for the VPC."
  type        = string
}

variable "availability_zones" {
  description = "Distinct AWS Availability Zones within aws_region, one per subnet in each tier."
  type        = list(string)
}

variable "alb_subnet_name_prefix" {
  description = "Name tag prefix for Internal ALB subnets shared across layers."
  type        = string
}

variable "alb_subnet_cidrs" {
  description = "Distinct IPv4 CIDR blocks for the Internal ALB subnets, aligned with availability_zones."
  type        = list(string)
}

variable "ecs_subnet_name_prefix" {
  description = "Name tag prefix for private ECS subnets shared across layers."
  type        = string
}

variable "ecs_subnet_cidrs" {
  description = "Distinct IPv4 CIDR blocks for the Private ECS subnets, aligned with availability_zones."
  type        = list(string)
}

variable "data_subnet_name_prefix" {
  description = "Name tag prefix for isolated data subnets shared across layers."
  type        = string
}

variable "data_subnet_cidrs" {
  description = "Distinct IPv4 CIDR blocks for the Isolated Data subnets, aligned with availability_zones."
  type        = list(string)
}

variable "alb_security_group_name" {
  description = "Name of the Internal ALB security group shared across layers."
  type        = string
}

variable "ecs_migration_security_group_name" {
  description = "Name of the ECS migration tasks security group shared with CI deployment."
  type        = string
}

variable "ecs_api_security_group_name" {
  description = "Name of the ECS API tasks security group shared across layers."
  type        = string
}

variable "valkey_security_group_name" {
  description = "Name of the ElastiCache for Valkey security group shared across layers."
  type        = string
}

variable "app_port" {
  description = "TCP port on which the ECS API containers listen for traffic from the Internal ALB."
  type        = number
}

variable "postgres_port" {
  description = "TCP port used by the PostgreSQL cluster."
  type        = number
}

variable "valkey_port" {
  description = "TCP port used by the ElastiCache for Valkey clusters."
  type        = number
}

# IAM Roles
variable "ecs_db_bootstrap_execution_role_name" {
  description = "Name of the operator-only ECS DB bootstrap task execution IAM role created in bootstrap."
  type        = string
}

variable "ecs_migration_execution_role_name" {
  description = "Name of the ECS Migration task execution IAM role created in bootstrap."
  type        = string
}

variable "ecs_execution_role_name" {
  description = "Name of the ECS API task execution IAM role created in bootstrap."
  type        = string
}

variable "ecs_migration_role_name" {
  description = "Name of the ECS Migration task IAM role created in bootstrap."
  type        = string
}

variable "cloudshell_operator_role_name" {
  description = "Name of the CloudShell operator IAM role created in bootstrap."
  type        = string
}

# SSM Parameters
variable "ssm_parameter_arns" {
  description = "Map of logical parameter keys to SSM Parameter Store ARNs sourced from infrastructure/ssm-parameters.json."
  type        = map(string)
}

# ECR
variable "ecr_repository_name" {
  description = "Name of the release ECR repository shared across layers."
  type        = string
}

variable "image_types" {
  description = "Distinct release image types used by the ECR publisher and tag selectors."
  type = object({
    api            = string
    migration      = string
    otel_collector = string
    fluent_bit     = string
  })
}

variable "ecr_untagged_retention_days" {
  description = "Number of days to retain untagged ECR images before expiration."
  type        = number
}

variable "ecr_retained_images_per_type" {
  description = "Number of tagged release images to retain per image type prefix (active plus rollback history)."
  type        = number
}

# Budget
variable "alert_email" {
  description = "Operator email address for AWS Budgets and Cost Anomaly Detection notifications."
  type        = string
}

variable "monthly_budget_limit_usd" {
  description = "Monthly AWS cost budget limit in USD."
  type        = number
}

variable "cost_anomaly_threshold_usd" {
  description = "Absolute USD impact threshold that triggers an immediate Cost Anomaly Detection alert."
  type        = number
}

# RDS PostgreSQL
variable "db_engine_version" {
  description = "PostgreSQL engine version for the Multi-AZ DB Cluster."
  type        = string
}

variable "db_instance_class" {
  description = "DB cluster instance class for the Multi-AZ DB Cluster members."
  type        = string
}

variable "db_allocated_storage" {
  description = "Allocated gp3 storage in GiB for the Multi-AZ DB Cluster."
  type        = number
}

variable "db_name" {
  description = "Initial application database name created on the RDS PostgreSQL cluster."
  type        = string
}

variable "db_master_username" {
  description = "Master username for the RDS PostgreSQL cluster."
  type        = string
}

variable "db_master_password_wo_version" {
  description = "Monotonic write-only password version incremented to trigger a master password update."
  type        = number
}

variable "db_backup_retention_period" {
  description = "Number of days to retain automated backups for point-in-time recovery."
  type        = number
}

variable "db_preferred_backup_window" {
  description = "Daily UTC time range during which automated backups are created (HH:MM-HH:MM)."
  type        = string
}

variable "db_preferred_maintenance_window" {
  description = "Weekly UTC time range during which maintenance may occur (ddd:HH:MM-ddd:HH:MM)."
  type        = string
}

# ECS
variable "ecs_cluster_name" {
  description = "Name of the ECS cluster shared across layers."
  type        = string
}

variable "ecs_capacity_provider" {
  description = "Capacity provider associated with the ECS cluster and used by the API service."
  type        = string
}

variable "ecs_db_bootstrap_task_family" {
  description = "ECS task definition family name for the operator-only DB bootstrap task."
  type        = string
}

variable "ecs_migration_task_family" {
  description = "ECS task definition family name for the standalone Migration task."
  type        = string
}

variable "ecs_log_group_prefix" {
  description = "A project-scoped CloudWatch name prefix for ECS log groups."
  type        = string
}

variable "otel_service_name" {
  description = "Service name used as OTEL_SERVICE_NAME for Fluent Bit log labels."
  type        = string
}

# Container Images
variable "publish_images_script_path" {
  description = "Absolute path to the ECR image publisher."
  type        = string
}

variable "release_sha" {
  description = "40-character lowercase Git commit SHA used to tag and resolve immutable release images."
  type        = string
}
