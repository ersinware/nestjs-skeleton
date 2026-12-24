locals {
  api_validation_fqdns = [cloudflare_dns_record.acm_validation["api"].name]
}

resource "aws_acm_certificate" "api_viewer" {
  provider = aws.us_east_1

  domain_name       = var.api_domain
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_acm_certificate" "assets_viewer" {
  provider = aws.us_east_1

  domain_name       = var.assets_domain
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_acm_certificate" "api_origin" {
  domain_name       = var.api_domain
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "cloudflare_dns_record" "acm_validation" {
  # In the same AWS account, ACM generates the identical DNS validation CNAME for
  # api_domain in both viewer and origin regions, so deduplicate by domain.
  for_each = {
    api    = one(aws_acm_certificate.api_viewer.domain_validation_options)
    assets = one(aws_acm_certificate.assets_viewer.domain_validation_options)
  }

  zone_id = var.cloudflare_zone_id
  # ACM appends a trailing dot; Cloudflare v5 strips it, so trim to avoid drift.
  name    = trimsuffix(each.value.resource_record_name, ".")
  type    = each.value.resource_record_type
  content = trimsuffix(each.value.resource_record_value, ".")
  ttl     = 1
  proxied = false
}

resource "aws_acm_certificate_validation" "api_viewer" {
  provider = aws.us_east_1

  certificate_arn         = aws_acm_certificate.api_viewer.arn
  validation_record_fqdns = local.api_validation_fqdns
}

resource "aws_acm_certificate_validation" "assets_viewer" {
  provider = aws.us_east_1

  certificate_arn         = aws_acm_certificate.assets_viewer.arn
  validation_record_fqdns = [cloudflare_dns_record.acm_validation["assets"].name]
}

resource "aws_acm_certificate_validation" "api_origin" {
  certificate_arn         = aws_acm_certificate.api_origin.arn
  validation_record_fqdns = local.api_validation_fqdns
}
