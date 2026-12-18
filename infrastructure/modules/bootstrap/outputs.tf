# Terraform State
output "tfstate_bucket_name" {
  description = "S3 bucket name for Terraform remote state."
  value       = aws_s3_bucket.tfstate.id
}

output "tfstate_bucket_arn" {
  description = "S3 bucket ARN for Terraform remote state."
  value       = aws_s3_bucket.tfstate.arn
}

# GitHub Actions OIDC
output "github_oidc_provider_arn" {
  description = "ARN of the GitHub Actions OIDC identity provider."
  value       = aws_iam_openid_connect_provider.github.arn
}

output "github_terraform_role_arn" {
  description = "ARN of the GitHub Actions Terraform role."
  value       = aws_iam_role.github_terraform.arn
}

output "github_image_build_role_arn" {
  description = "ARN of the GitHub Actions image build role."
  value       = aws_iam_role.github_image_build.arn
}

output "github_deployment_role_arn" {
  description = "ARN of the GitHub Actions deployment role."
  value       = aws_iam_role.github_deployment.arn
}

# ECS Task Roles
output "ecs_execution_role_arn" {
  description = "ARN of the ECS task execution role."
  value       = aws_iam_role.ecs_execution.arn
}

output "ecs_migration_execution_role_arn" {
  description = "ARN of the ECS Migration task execution role."
  value       = aws_iam_role.ecs_migration_execution.arn
}

output "ecs_runtime_role_arn" {
  description = "ARN of the ECS API runtime task role."
  value       = aws_iam_role.ecs_runtime.arn
}

output "ecs_migration_role_arn" {
  description = "ARN of the ECS Migration task role."
  value       = aws_iam_role.ecs_migration.arn
}

# CloudShell Operator
output "cloudshell_operator_role_arn" {
  description = "ARN of the CloudShell database operator role."
  value       = aws_iam_role.cloudshell_operator.arn
}

# Account-level AWS Service-Linked Roles
output "elasticache_service_linked_role_arn" {
  description = "ARN of the account-level ElastiCache service-linked role."
  value       = aws_iam_service_linked_role.elasticache.arn
}

# Uncomment when Grafana Cloud integration is enabled (Section 4).
# output "grafana_integration_role_arn" {
#   description = "ARN of the Grafana CloudWatch integration role."
#   value       = aws_iam_role.grafana_integration.arn
# }
