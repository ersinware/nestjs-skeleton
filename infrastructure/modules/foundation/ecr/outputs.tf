# Repository
output "repository_name" {
  description = "Name of the release ECR repository."
  value       = aws_ecr_repository.release.name
}

output "repository_url" {
  description = "URL of the release ECR repository."
  value       = aws_ecr_repository.release.repository_url
}
