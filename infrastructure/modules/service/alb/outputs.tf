# Load Balancer
output "arn" {
  description = "ARN of the Internal Application Load Balancer."
  value       = aws_lb.api.arn
}

output "dns_name" {
  description = "DNS hostname of the Internal Application Load Balancer."
  value       = aws_lb.api.dns_name
}

# Target Group & Listener
output "target_group_arn" {
  description = "ARN of the Internal ALB target group for ECS API tasks."
  value       = aws_lb_target_group.api.arn
}

output "listener_arn" {
  description = "ARN of the Internal ALB listener binding the API target group to the load balancer."
  value       = aws_lb_listener.https.arn
}
