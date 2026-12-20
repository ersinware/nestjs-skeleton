output "bucket_name" {
  description = "Name of the private S3 Standard asset bucket."
  value       = aws_s3_bucket.assets.bucket
}
