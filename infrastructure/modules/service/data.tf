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

data "aws_subnets" "alb" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.main.id]
  }

  filter {
    name   = "tag:Name"
    values = ["${var.alb_subnet_name_prefix}*"]
  }

  filter {
    name   = "tag:Project"
    values = [var.project]
  }

  filter {
    name   = "tag:Environment"
    values = [var.environment]
  }

  lifecycle {
    postcondition {
      condition     = length(self.ids) == var.subnet_count
      error_message = "Expected ${var.subnet_count} ALB subnets in the foundation VPC."
    }
  }
}

data "aws_subnet" "alb" {
  for_each = toset(data.aws_subnets.alb.ids)
  id       = each.value
}

data "aws_subnets" "ecs" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.main.id]
  }

  filter {
    name   = "tag:Name"
    values = ["${var.ecs_subnet_name_prefix}*"]
  }

  filter {
    name   = "tag:Project"
    values = [var.project]
  }

  filter {
    name   = "tag:Environment"
    values = [var.environment]
  }

  lifecycle {
    postcondition {
      condition     = length(self.ids) == var.subnet_count
      error_message = "Expected ${var.subnet_count} ECS subnets in the foundation VPC."
    }
  }
}

data "aws_subnets" "data" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.main.id]
  }

  filter {
    name   = "tag:Name"
    values = ["${var.data_subnet_name_prefix}*"]
  }

  filter {
    name   = "tag:Project"
    values = [var.project]
  }

  filter {
    name   = "tag:Environment"
    values = [var.environment]
  }

  lifecycle {
    postcondition {
      condition     = length(self.ids) == var.subnet_count
      error_message = "Expected ${var.subnet_count} data subnets in the foundation VPC."
    }
  }
}

data "aws_security_group" "alb" {
  vpc_id = data.aws_vpc.main.id
  name   = var.alb_security_group_name
}

data "aws_security_group" "ecs_api" {
  vpc_id = data.aws_vpc.main.id
  name   = var.ecs_api_security_group_name
}

data "aws_security_group" "valkey" {
  vpc_id = data.aws_vpc.main.id
  name   = var.valkey_security_group_name
}

data "aws_ecs_cluster" "main" {
  cluster_name = var.ecs_cluster_name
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
