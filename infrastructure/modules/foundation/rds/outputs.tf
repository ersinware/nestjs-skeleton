# Cluster
output "cluster_id" {
  description = "Identifier of the RDS PostgreSQL Multi-AZ DB Cluster."
  value       = aws_rds_cluster.main.cluster_identifier
}

output "cluster_arn" {
  description = "ARN of the RDS PostgreSQL Multi-AZ DB Cluster."
  value       = aws_rds_cluster.main.arn
}

# Connection
output "writer_endpoint" {
  description = "Writer endpoint of the RDS PostgreSQL Multi-AZ DB Cluster."
  value       = aws_rds_cluster.main.endpoint
}

output "reader_endpoint" {
  description = "Reader endpoint of the RDS PostgreSQL Multi-AZ DB Cluster."
  value       = aws_rds_cluster.main.reader_endpoint
}

output "port" {
  description = "TCP port on which the RDS PostgreSQL cluster accepts connections."
  value       = aws_rds_cluster.main.port
}

output "database_name" {
  description = "Initial application database name on the RDS PostgreSQL cluster."
  value       = aws_rds_cluster.main.database_name
}

output "master_username" {
  description = "Master username of the RDS PostgreSQL cluster."
  value       = aws_rds_cluster.main.master_username
}

# Supporting Resources
output "parameter_group_name" {
  description = "Name of the RDS DB cluster parameter group."
  value       = aws_rds_cluster_parameter_group.main.name
}

output "subnet_group_name" {
  description = "Name of the RDS DB subnet group."
  value       = aws_db_subnet_group.main.name
}
