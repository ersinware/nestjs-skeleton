output "trail_arn" {
  description = "ARN of the multi-region management-events CloudTrail."
  value       = aws_cloudtrail.main.arn
}

output "bucket_name" {
  description = "Name of the S3 bucket storing CloudTrail audit logs."
  value       = aws_s3_bucket.cloudtrail.bucket
}
