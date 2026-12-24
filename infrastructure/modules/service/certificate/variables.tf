locals {
  domain_pattern = "^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,}$"
}

# Certificates & Domains
variable "cloudflare_zone_id" {
  description = "Cloudflare Zone ID managing DNS validation and CNAME records for API and asset domains."
  type        = string

  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.cloudflare_zone_id))
    error_message = "cloudflare_zone_id must be a 32-character lowercase hexadecimal Cloudflare Zone ID."
  }
}

variable "api_domain" {
  description = "Fully qualified domain name served by the API CloudFront distribution and Internal ALB."
  type        = string

  validation {
    condition     = can(regex(local.domain_pattern, var.api_domain))
    error_message = "api_domain must be a valid lowercase FQDN without scheme, path, or trailing dot."
  }
}

variable "assets_domain" {
  description = "Fully qualified domain name served by the assets CloudFront distribution."
  type        = string

  validation {
    condition     = can(regex(local.domain_pattern, var.assets_domain)) && var.assets_domain != var.api_domain
    error_message = "assets_domain must be a valid lowercase FQDN distinct from api_domain."
  }
}
