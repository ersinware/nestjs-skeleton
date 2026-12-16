output "ecr_repository_name" {
  description = "Name of the release ECR repository."
  value       = aws_ecr_repository.release.name
}

output "ecr_repository_arn" {
  description = "ARN of the release ECR repository."
  value       = aws_ecr_repository.release.arn
}

output "ecr_repository_url" {
  description = "URL of the release ECR repository."
  value       = aws_ecr_repository.release.repository_url
}

output "cloudtrail_arn" {
  description = "ARN of the multi-region management-events CloudTrail."
  value       = aws_cloudtrail.main.arn
}

output "cloudtrail_bucket_name" {
  description = "Name of the S3 bucket storing CloudTrail audit logs."
  value       = aws_s3_bucket.cloudtrail.bucket
}

output "monthly_budget_name" {
  description = "Name of the monthly AWS cost budget."
  value       = aws_budgets_budget.monthly.name
}

output "cost_anomaly_monitor_arn" {
  description = "ARN of the AWS Cost Anomaly Detection monitor."
  value       = aws_ce_anomaly_monitor.services.arn
}
