output "bucket_name" {
  description = "Name of the private S3 Standard asset bucket."
  value       = aws_s3_bucket.assets.bucket
}

output "bucket_arn" {
  description = "ARN of the private S3 Standard asset bucket."
  value       = aws_s3_bucket.assets.arn
}

output "bucket_regional_domain_name" {
  description = "Regional domain name of the private S3 Standard asset bucket."
  value       = aws_s3_bucket.assets.bucket_regional_domain_name
}

output "ecs_runtime_s3_policy_name" {
  description = "Name of the inline S3 IAM policy attached to the ECS runtime role."
  value       = aws_iam_role_policy.ecs_runtime_s3_permissions.name
}
