# Viewer & Origin Certificates
output "api_viewer_certificate_arn" {
  description = "ARN of the validated us-east-1 ACM certificate for the API CloudFront distribution."
  value       = aws_acm_certificate_validation.api_viewer.certificate_arn
}

output "assets_viewer_certificate_arn" {
  description = "ARN of the validated us-east-1 ACM certificate for the assets CloudFront distribution."
  value       = aws_acm_certificate_validation.assets_viewer.certificate_arn
}

output "api_origin_certificate_arn" {
  description = "ARN of the validated regional ACM certificate for the Internal ALB HTTPS listener."
  value       = aws_acm_certificate_validation.api_origin.certificate_arn
}
