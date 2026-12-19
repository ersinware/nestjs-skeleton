# Cluster
output "cluster_name" {
  description = "Name of the ECS cluster."
  value       = aws_ecs_cluster.main.name
}

output "cluster_arn" {
  description = "ARN of the ECS cluster."
  value       = aws_ecs_cluster.main.arn
}

# Migration Task
output "migration_task_definition_arn" {
  description = "Full ARN (including revision) of the standalone ECS Migration task definition."
  value       = aws_ecs_task_definition.migration.arn
}

output "migration_task_definition_family" {
  description = "Family name of the standalone ECS Migration task definition."
  value       = aws_ecs_task_definition.migration.family
}
