output "ssm_parameter_paths" {
  description = "Map of logical parameter keys to SSM Parameter Store paths."
  value       = local.ssm_parameter_paths
}

output "ssm_parameter_arns" {
  description = "Map of logical parameter keys to SSM Parameter Store ARNs."
  value       = local.ssm_parameter_arns
}
