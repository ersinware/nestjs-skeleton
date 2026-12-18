output "monthly_budget_name" {
  description = "Name of the monthly AWS cost budget."
  value       = aws_budgets_budget.monthly.name
}

output "cost_anomaly_monitor_arn" {
  description = "ARN of the AWS Cost Anomaly Detection monitor."
  value       = aws_ce_anomaly_monitor.services.arn
}
