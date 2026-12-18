resource "aws_subnet" "alb" {
  for_each = {
    for idx, az in var.availability_zones :
    local.az_suffixes[idx] => {
      availability_zone = az
      cidr_block        = var.alb_subnet_cidrs[idx]
    }
  }

  vpc_id                  = aws_vpc.main.id
  availability_zone       = each.value.availability_zone
  cidr_block              = each.value.cidr_block
  map_public_ip_on_launch = false

  tags = {
    Name = "${local.name_prefix}-alb-subnet-${each.key}"
  }
}

resource "aws_subnet" "ecs" {
  for_each = {
    for idx, az in var.availability_zones :
    local.az_suffixes[idx] => {
      availability_zone = az
      cidr_block        = var.ecs_subnet_cidrs[idx]
    }
  }

  vpc_id                  = aws_vpc.main.id
  availability_zone       = each.value.availability_zone
  cidr_block              = each.value.cidr_block
  map_public_ip_on_launch = false

  tags = {
    Name = "${local.name_prefix}-ecs-subnet-${each.key}"
  }
}

resource "aws_subnet" "data" {
  for_each = {
    for idx, az in var.availability_zones :
    local.az_suffixes[idx] => {
      availability_zone = az
      cidr_block        = var.data_subnet_cidrs[idx]
    }
  }

  vpc_id                  = aws_vpc.main.id
  availability_zone       = each.value.availability_zone
  cidr_block              = each.value.cidr_block
  map_public_ip_on_launch = false

  tags = {
    Name = "${local.name_prefix}-data-subnet-${each.key}"
  }
}
