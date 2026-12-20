# Target Group & Listener
output "target_group_arn" {
  description = "ARN of the Internal ALB target group for ECS API tasks."
  value       = aws_lb_target_group.api.arn
}

output "listener_arn" {
  description = "ARN of the Internal ALB listener binding the API target group to the load balancer."
  value       = aws_lb_listener.http.arn
}
