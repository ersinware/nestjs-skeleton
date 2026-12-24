locals {
  domain_pattern                 = "^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,}$"
  viewer_certificate_arn_pattern = "^arn:aws:acm:${var.viewer_certificate_region}:[0-9]{12}:certificate/[0-9a-f-]+$"
}

# Core
variable "name_prefix" {
  description = "A project and environment prefix for AWS resource names."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]*[a-z0-9]$", var.name_prefix))
    error_message = "name_prefix must contain lowercase letters, digits or internal hyphens."
  }
}

# Network & ALB
variable "vpc_id" {
  description = "ID of the VPC hosting the Internal ALB and CloudFront VPC Origin."
  type        = string

  validation {
    condition     = can(regex("^vpc-[0-9a-f]+$", var.vpc_id))
    error_message = "vpc_id must be a valid AWS VPC ID."
  }
}

variable "alb_arn" {
  description = "ARN of the Internal ALB targeted by the CloudFront VPC Origin."
  type        = string

  validation {
    condition     = can(regex("^arn:aws:elasticloadbalancing:[a-z]{2}(-[a-z]+)+-[0-9]+:[0-9]{12}:loadbalancer/app/.+$", var.alb_arn))
    error_message = "alb_arn must be a valid AWS Application Load Balancer ARN."
  }
}

variable "alb_dns_name" {
  description = "DNS hostname of the Internal ALB used as the API CloudFront origin domain name."
  type        = string

  validation {
    condition     = length(trimspace(var.alb_dns_name)) > 0
    error_message = "alb_dns_name must be a non-empty hostname."
  }
}

variable "alb_security_group_id" {
  description = "Security group ID attached to the Internal ALB."
  type        = string

  validation {
    condition     = can(regex("^sg-[0-9a-f]+$", var.alb_security_group_id))
    error_message = "alb_security_group_id must be a valid AWS security group ID."
  }
}

variable "alb_https_port" {
  description = "An integer HTTPS listener port between 1 and 65535."
  type        = number

  validation {
    condition     = var.alb_https_port >= 1 && var.alb_https_port <= 65535 && floor(var.alb_https_port) == var.alb_https_port
    error_message = "alb_https_port must be an integer HTTPS listener port between 1 and 65535."
  }
}

# Certificates & Domains
variable "viewer_certificate_region" {
  description = "AWS region required for CloudFront viewer certificates."
  type        = string

  validation {
    condition     = can(regex("^[a-z]{2}(-[a-z]+)+-[0-9]+$", var.viewer_certificate_region))
    error_message = "viewer_certificate_region must be a valid AWS region identifier."
  }
}

variable "cloudflare_zone_id" {
  description = "Cloudflare Zone ID managing DNS records for API and asset domains."
  type        = string

  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.cloudflare_zone_id))
    error_message = "cloudflare_zone_id must be a 32-character lowercase hexadecimal Cloudflare Zone ID."
  }
}

variable "api_domain" {
  description = "Fully qualified domain name aliased on the API CloudFront distribution."
  type        = string

  validation {
    condition     = can(regex(local.domain_pattern, var.api_domain))
    error_message = "api_domain must be a valid lowercase FQDN without scheme, path, or trailing dot."
  }
}

variable "assets_domain" {
  description = "Fully qualified domain name aliased on the assets CloudFront distribution."
  type        = string

  validation {
    condition     = can(regex(local.domain_pattern, var.assets_domain)) && var.assets_domain != var.api_domain
    error_message = "assets_domain must be a valid lowercase FQDN distinct from api_domain."
  }
}

variable "api_viewer_certificate_arn" {
  description = "ARN of the validated viewer ACM certificate for the API CloudFront distribution."
  type        = string

  validation {
    condition     = can(regex(local.viewer_certificate_arn_pattern, var.api_viewer_certificate_arn))
    error_message = "api_viewer_certificate_arn must be a valid CloudFront viewer ACM certificate ARN."
  }
}

variable "assets_viewer_certificate_arn" {
  description = "ARN of the validated viewer ACM certificate for the assets CloudFront distribution."
  type        = string

  validation {
    condition     = can(regex(local.viewer_certificate_arn_pattern, var.assets_viewer_certificate_arn))
    error_message = "assets_viewer_certificate_arn must be a valid CloudFront viewer ACM certificate ARN."
  }
}

# Storage
variable "assets_bucket_id" {
  description = "ID of the private S3 asset bucket receiving the combined TLS and OAC bucket policy."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$", var.assets_bucket_id))
    error_message = "assets_bucket_id must be a valid S3 bucket name."
  }
}

variable "assets_bucket_arn" {
  description = "ARN of the private S3 asset bucket."
  type        = string

  validation {
    condition     = can(regex("^arn:aws:s3:::[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$", var.assets_bucket_arn))
    error_message = "assets_bucket_arn must be a valid S3 bucket ARN."
  }
}

variable "assets_bucket_regional_domain_name" {
  description = "Regional domain name of the private S3 asset bucket used as the assets CloudFront origin."
  type        = string

  validation {
    condition     = length(trimspace(var.assets_bucket_regional_domain_name)) > 0
    error_message = "assets_bucket_regional_domain_name must be a non-empty hostname."
  }
}
