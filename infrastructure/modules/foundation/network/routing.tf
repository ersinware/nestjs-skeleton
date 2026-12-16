resource "aws_nat_gateway" "regional" {
  vpc_id            = aws_vpc.main.id
  availability_mode = "regional"

  tags = {
    Name = "${local.name_prefix}-regional-nat-gateway"
  }

  depends_on = [aws_internet_gateway.main]
}

resource "aws_route_table" "alb" {
  vpc_id = aws_vpc.main.id

  tags = {
    Name = "${local.name_prefix}-alb-rt"
  }
}

resource "aws_route_table" "ecs" {
  vpc_id = aws_vpc.main.id

  tags = {
    Name = "${local.name_prefix}-ecs-rt"
  }
}

resource "aws_route" "ecs_internet_egress" {
  route_table_id         = aws_route_table.ecs.id
  destination_cidr_block = "0.0.0.0/0"
  nat_gateway_id         = aws_nat_gateway.regional.id
}

resource "aws_route_table" "data" {
  vpc_id = aws_vpc.main.id

  tags = {
    Name = "${local.name_prefix}-data-rt"
  }
}

resource "aws_route_table_association" "alb" {
  for_each = aws_subnet.alb

  subnet_id      = each.value.id
  route_table_id = aws_route_table.alb.id
}

resource "aws_route_table_association" "ecs" {
  for_each = aws_subnet.ecs

  subnet_id      = each.value.id
  route_table_id = aws_route_table.ecs.id
}

resource "aws_route_table_association" "data" {
  for_each = aws_subnet.data

  subnet_id      = each.value.id
  route_table_id = aws_route_table.data.id
}
