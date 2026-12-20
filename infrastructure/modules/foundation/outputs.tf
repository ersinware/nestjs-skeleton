# RDS PostgreSQL
output "rds_writer_endpoint" {
  description = "Writer endpoint of the RDS PostgreSQL Multi-AZ DB Cluster."
  value       = module.rds.writer_endpoint
}

output "rds_reader_endpoint" {
  description = "Reader endpoint of the RDS PostgreSQL Multi-AZ DB Cluster."
  value       = module.rds.reader_endpoint
}

output "rds_port" {
  description = "TCP port on which the RDS PostgreSQL cluster accepts connections."
  value       = module.rds.port
}

output "rds_database_name" {
  description = "Initial application database name on the RDS PostgreSQL cluster."
  value       = module.rds.database_name
}
