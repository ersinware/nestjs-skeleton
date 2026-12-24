resource "aws_ecs_service" "api" {
  name                               = var.api_service_name
  cluster                            = var.cluster_arn
  task_definition                    = aws_ecs_task_definition.api.arn
  desired_count                      = 2
  availability_zone_rebalancing      = "ENABLED"
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 150
  health_check_grace_period_seconds  = 60
  enable_ecs_managed_tags            = true

  capacity_provider_strategy {
    capacity_provider = var.capacity_provider
    weight            = 1
  }

  deployment_controller {
    type = "ECS"
  }

  deployment_configuration {
    strategy = "ROLLING"
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  network_configuration {
    subnets          = var.subnet_ids
    security_groups  = [var.security_group_id]
    assign_public_ip = false
  }

  load_balancer {
    target_group_arn = var.alb_target_group_arn
    container_name   = local.api_container_name
    container_port   = var.api_env.PORT
  }

  lifecycle {
    ignore_changes = [
      task_definition,
      desired_count,
    ]

    precondition {
      condition     = length(var.alb_listener_arn) > 0
      error_message = "An ALB listener must bind the target group before ECS creates or updates the service."
    }
  }
}
