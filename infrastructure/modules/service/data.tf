data "aws_vpc" "main" {
  filter {
    name   = "tag:Name"
    values = [var.vpc_name]
  }

  filter {
    name   = "tag:Project"
    values = [var.project]
  }

  filter {
    name   = "tag:Environment"
    values = [var.environment]
  }
}

data "aws_subnets" "data" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.main.id]
  }

  filter {
    name   = "tag:Name"
    values = ["${var.data_subnet_name_prefix}-*"]
  }

  filter {
    name   = "tag:Project"
    values = [var.project]
  }

  filter {
    name   = "tag:Environment"
    values = [var.environment]
  }
}

data "aws_security_group" "valkey" {
  vpc_id = data.aws_vpc.main.id
  name   = var.valkey_security_group_name
}

data "aws_iam_role" "ecs_execution" {
  name = var.ecs_execution_role_name
}

data "aws_iam_role" "ecs_runtime" {
  name = var.ecs_runtime_role_name
}

data "aws_ecr_repository" "release" {
  name = var.ecr_repository_name
}
