locals {
  name_prefix = "${var.project}-${var.environment}"
}

resource "aws_lb" "api" {
  name                       = "${local.name_prefix}-alb"
  internal                   = true
  load_balancer_type         = "application"
  subnets                    = var.subnet_ids
  security_groups            = [var.security_group_id]
  drop_invalid_header_fields = true
  xff_header_processing_mode = "append"
  enable_deletion_protection = true
}

resource "aws_lb_target_group" "api" {
  name                 = "${local.name_prefix}-api"
  port                 = var.app_port
  protocol             = "HTTP"
  target_type          = "ip"
  vpc_id               = var.vpc_id
  deregistration_delay = 30

  stickiness {
    enabled = false
    type    = "lb_cookie"
  }

  health_check {
    enabled             = true
    protocol            = "HTTP"
    path                = "/api/health/live"
    interval            = 10
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 2
    matcher             = "204"
  }
}

# TODO(3.5): Replace this temporary internal HTTP:80 listener with HTTPS:443 (ACM certificate + CloudFront VPC Origin SG ingress).
# Required so AWS ECS can attach the target group and run health checks; alb-sg currently has zero ingress rules.
resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.api.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}
