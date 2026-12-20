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
