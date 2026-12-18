locals {
  name_prefix = "${var.project}-${var.environment}"
}

data "aws_vpc" "main" {
  filter {
    name   = "tag:Name"
    values = ["${local.name_prefix}-vpc"]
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
    values = ["${local.name_prefix}-data-subnet-*"]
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
  name   = "${local.name_prefix}-valkey-sg"
}

data "aws_iam_role" "ecs_runtime" {
  name = "${local.name_prefix}-ecs-runtime-role"
}
