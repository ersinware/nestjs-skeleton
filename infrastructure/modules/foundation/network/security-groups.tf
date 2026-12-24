locals {
  ecs_migration_security_group_name       = "${var.name_prefix}-ecs-migration-sg"
  cloudshell_operator_security_group_name = "${var.name_prefix}-cloudshell-operator-sg"
  rds_security_group_name                 = "${var.name_prefix}-rds-sg"

  # Egress
  vpc_dns_resolver_cidr = "${cidrhost(var.vpc_cidr, 2)}/32"
  vpc_dns_port          = 53
  https_egress_port     = 443
}

# Security Groups
resource "aws_security_group" "alb" {
  name        = var.alb_security_group_name
  description = "Security group for the Internal ALB (ingress from CloudFront VPC Origin is attached in service state)."
  vpc_id      = aws_vpc.main.id

  tags = {
    Name = var.alb_security_group_name
  }
}

resource "aws_security_group" "ecs_api" {
  name        = var.ecs_api_security_group_name
  description = "Security group for ECS API tasks."
  vpc_id      = aws_vpc.main.id

  tags = {
    Name = var.ecs_api_security_group_name
  }
}

resource "aws_security_group" "ecs_migration" {
  name        = local.ecs_migration_security_group_name
  description = "Security group for one-off ECS database migration tasks."
  vpc_id      = aws_vpc.main.id

  tags = {
    Name = local.ecs_migration_security_group_name
  }
}

resource "aws_security_group" "cloudshell_operator" {
  name        = local.cloudshell_operator_security_group_name
  description = "Security group for VPC-attached CloudShell operator sessions."
  vpc_id      = aws_vpc.main.id

  tags = {
    Name = local.cloudshell_operator_security_group_name
  }
}

resource "aws_security_group" "rds" {
  name        = local.rds_security_group_name
  description = "Security group for the RDS PostgreSQL cluster."
  vpc_id      = aws_vpc.main.id

  tags = {
    Name = local.rds_security_group_name
  }
}

resource "aws_security_group" "valkey" {
  name        = var.valkey_security_group_name
  description = "Security group for ElastiCache for Valkey clusters."
  vpc_id      = aws_vpc.main.id

  tags = {
    Name = var.valkey_security_group_name
  }
}

# Ingress Rules
# TODO(3.5): Attach ALB ingress rule from the CloudFront VPC Origin SG in the service stack.
resource "aws_vpc_security_group_ingress_rule" "ecs_api_from_alb" {
  security_group_id            = aws_security_group.ecs_api.id
  referenced_security_group_id = aws_security_group.alb.id
  description                  = "Allow HTTP traffic from Internal ALB to ECS API tasks."
  ip_protocol                  = "tcp"
  from_port                    = var.app_port
  to_port                      = var.app_port
}

resource "aws_vpc_security_group_ingress_rule" "rds_from_ecs_api" {
  security_group_id            = aws_security_group.rds.id
  referenced_security_group_id = aws_security_group.ecs_api.id
  description                  = "Allow PostgreSQL access from ECS API tasks."
  ip_protocol                  = "tcp"
  from_port                    = var.postgres_port
  to_port                      = var.postgres_port
}

resource "aws_vpc_security_group_ingress_rule" "rds_from_ecs_migration" {
  security_group_id            = aws_security_group.rds.id
  referenced_security_group_id = aws_security_group.ecs_migration.id
  description                  = "Allow PostgreSQL access from ECS migration tasks."
  ip_protocol                  = "tcp"
  from_port                    = var.postgres_port
  to_port                      = var.postgres_port
}

resource "aws_vpc_security_group_ingress_rule" "rds_from_cloudshell_operator" {
  security_group_id            = aws_security_group.rds.id
  referenced_security_group_id = aws_security_group.cloudshell_operator.id
  description                  = "Allow PostgreSQL access from VPC-attached CloudShell operator sessions."
  ip_protocol                  = "tcp"
  from_port                    = var.postgres_port
  to_port                      = var.postgres_port
}

resource "aws_vpc_security_group_ingress_rule" "valkey_from_ecs_api" {
  security_group_id            = aws_security_group.valkey.id
  referenced_security_group_id = aws_security_group.ecs_api.id
  description                  = "Allow Valkey access from ECS API tasks."
  ip_protocol                  = "tcp"
  from_port                    = var.valkey_port
  to_port                      = var.valkey_port
}

# Egress Rules — Internal ALB
resource "aws_vpc_security_group_egress_rule" "alb_to_ecs_api" {
  security_group_id            = aws_security_group.alb.id
  referenced_security_group_id = aws_security_group.ecs_api.id
  description                  = "Allow Internal ALB to forward requests to ECS API tasks."
  ip_protocol                  = "tcp"
  from_port                    = var.app_port
  to_port                      = var.app_port
}

# Egress Rules — ECS API
resource "aws_vpc_security_group_egress_rule" "ecs_api_to_rds" {
  security_group_id            = aws_security_group.ecs_api.id
  referenced_security_group_id = aws_security_group.rds.id
  description                  = "Allow ECS API tasks to connect to PostgreSQL."
  ip_protocol                  = "tcp"
  from_port                    = var.postgres_port
  to_port                      = var.postgres_port
}

resource "aws_vpc_security_group_egress_rule" "ecs_api_to_valkey" {
  security_group_id            = aws_security_group.ecs_api.id
  referenced_security_group_id = aws_security_group.valkey.id
  description                  = "Allow ECS API tasks to connect to Valkey."
  ip_protocol                  = "tcp"
  from_port                    = var.valkey_port
  to_port                      = var.valkey_port
}

resource "aws_vpc_security_group_egress_rule" "ecs_api_to_https" {
  security_group_id = aws_security_group.ecs_api.id
  cidr_ipv4         = "0.0.0.0/0"
  description       = "Allow HTTPS egress for AWS APIs, ECR, SSM, S3, Grafana Cloud, Sentry, and email provider."
  ip_protocol       = "tcp"
  from_port         = local.https_egress_port
  to_port           = local.https_egress_port
}

resource "aws_vpc_security_group_egress_rule" "ecs_api_to_vpc_dns_udp" {
  security_group_id = aws_security_group.ecs_api.id
  cidr_ipv4         = local.vpc_dns_resolver_cidr
  description       = "Allow UDP DNS queries to the VPC DNS resolver."
  ip_protocol       = "udp"
  from_port         = local.vpc_dns_port
  to_port           = local.vpc_dns_port
}

resource "aws_vpc_security_group_egress_rule" "ecs_api_to_vpc_dns_tcp" {
  security_group_id = aws_security_group.ecs_api.id
  cidr_ipv4         = local.vpc_dns_resolver_cidr
  description       = "Allow TCP DNS queries to the VPC DNS resolver."
  ip_protocol       = "tcp"
  from_port         = local.vpc_dns_port
  to_port           = local.vpc_dns_port
}

# Egress Rules — ECS Migration
resource "aws_vpc_security_group_egress_rule" "ecs_migration_to_rds" {
  security_group_id            = aws_security_group.ecs_migration.id
  referenced_security_group_id = aws_security_group.rds.id
  description                  = "Allow ECS migration tasks to connect to PostgreSQL."
  ip_protocol                  = "tcp"
  from_port                    = var.postgres_port
  to_port                      = var.postgres_port
}

resource "aws_vpc_security_group_egress_rule" "ecs_migration_to_https" {
  security_group_id = aws_security_group.ecs_migration.id
  cidr_ipv4         = "0.0.0.0/0"
  description       = "Allow HTTPS egress for AWS APIs, ECR, SSM, and S3."
  ip_protocol       = "tcp"
  from_port         = local.https_egress_port
  to_port           = local.https_egress_port
}

resource "aws_vpc_security_group_egress_rule" "ecs_migration_to_vpc_dns_udp" {
  security_group_id = aws_security_group.ecs_migration.id
  cidr_ipv4         = local.vpc_dns_resolver_cidr
  description       = "Allow UDP DNS queries to the VPC DNS resolver."
  ip_protocol       = "udp"
  from_port         = local.vpc_dns_port
  to_port           = local.vpc_dns_port
}

resource "aws_vpc_security_group_egress_rule" "ecs_migration_to_vpc_dns_tcp" {
  security_group_id = aws_security_group.ecs_migration.id
  cidr_ipv4         = local.vpc_dns_resolver_cidr
  description       = "Allow TCP DNS queries to the VPC DNS resolver."
  ip_protocol       = "tcp"
  from_port         = local.vpc_dns_port
  to_port           = local.vpc_dns_port
}

# Egress Rules — CloudShell Operator
resource "aws_vpc_security_group_egress_rule" "cloudshell_operator_to_rds" {
  security_group_id            = aws_security_group.cloudshell_operator.id
  referenced_security_group_id = aws_security_group.rds.id
  description                  = "Allow CloudShell operator sessions to connect to PostgreSQL."
  ip_protocol                  = "tcp"
  from_port                    = var.postgres_port
  to_port                      = var.postgres_port
}

resource "aws_vpc_security_group_egress_rule" "cloudshell_operator_to_https" {
  security_group_id = aws_security_group.cloudshell_operator.id
  cidr_ipv4         = "0.0.0.0/0"
  description       = "Allow HTTPS egress for AWS APIs and SSM Parameter Store."
  ip_protocol       = "tcp"
  from_port         = local.https_egress_port
  to_port           = local.https_egress_port
}

resource "aws_vpc_security_group_egress_rule" "cloudshell_operator_to_vpc_dns_udp" {
  security_group_id = aws_security_group.cloudshell_operator.id
  cidr_ipv4         = local.vpc_dns_resolver_cidr
  description       = "Allow UDP DNS queries to the VPC DNS resolver."
  ip_protocol       = "udp"
  from_port         = local.vpc_dns_port
  to_port           = local.vpc_dns_port
}

resource "aws_vpc_security_group_egress_rule" "cloudshell_operator_to_vpc_dns_tcp" {
  security_group_id = aws_security_group.cloudshell_operator.id
  cidr_ipv4         = local.vpc_dns_resolver_cidr
  description       = "Allow TCP DNS queries to the VPC DNS resolver."
  ip_protocol       = "tcp"
  from_port         = local.vpc_dns_port
  to_port           = local.vpc_dns_port
}
