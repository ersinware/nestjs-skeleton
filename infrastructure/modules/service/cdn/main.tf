# Shared Settings

locals {
  api_origin_ssl_protocols = ["TLSv1.2"]
  api_origin_id            = "${var.name_prefix}-api-alb"
  assets_origin_id         = "${var.name_prefix}-assets-s3"

  asset_objects_arn = "${var.assets_bucket_arn}/*"

  error_response_codes = [
    400,
    403,
    404,
    405,
    414,
    416,
    500,
    501,
    502,
    503,
    504,
  ]
}

resource "aws_cloudfront_response_headers_policy" "hsts" {
  name = "${var.name_prefix}-hsts"

  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 31536000
      include_subdomains         = true
      override                   = true
    }
  }
}

# API CloudFront Settings

data "aws_cloudfront_cache_policy" "api" {
  name = "UseOriginCacheControlHeaders-QueryStrings"
}

data "aws_cloudfront_origin_request_policy" "all_viewer" {
  name = "Managed-AllViewer"
}

resource "aws_cloudfront_vpc_origin" "api" {
  vpc_origin_endpoint_config {
    arn                    = var.alb_arn
    name                   = "${var.name_prefix}-api-vpc-origin"
    http_port              = 80
    https_port             = var.alb_https_port
    origin_protocol_policy = "https-only"

    origin_ssl_protocols {
      items    = local.api_origin_ssl_protocols
      quantity = length(local.api_origin_ssl_protocols)
    }
  }
}

data "aws_security_group" "cloudfront_vpc_origin" {
  vpc_id = var.vpc_id
  name   = "CloudFront-VPCOrigins-Service-SG"

  depends_on = [aws_cloudfront_vpc_origin.api]
}

resource "aws_vpc_security_group_ingress_rule" "alb_from_cloudfront_vpc_origin" {
  security_group_id            = var.alb_security_group_id
  referenced_security_group_id = data.aws_security_group.cloudfront_vpc_origin.id
  ip_protocol                  = "tcp"
  from_port                    = var.alb_https_port
  to_port                      = var.alb_https_port
  description                  = "Allow HTTPS ingress from CloudFront VPC Origin."
}

resource "aws_cloudfront_distribution" "api" {
  comment         = "${var.name_prefix} API distribution"
  enabled         = true
  is_ipv6_enabled = true
  http_version    = "http2and3"
  aliases         = [var.api_domain]

  origin {
    domain_name = var.alb_dns_name
    origin_id   = local.api_origin_id

    vpc_origin_config {
      vpc_origin_id = aws_cloudfront_vpc_origin.api.id
    }
  }

  default_cache_behavior {
    target_origin_id           = local.api_origin_id
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    response_headers_policy_id = aws_cloudfront_response_headers_policy.hsts.id
    cache_policy_id            = data.aws_cloudfront_cache_policy.api.id
    origin_request_policy_id   = data.aws_cloudfront_origin_request_policy.all_viewer.id
  }

  dynamic "custom_error_response" {
    for_each = local.error_response_codes

    content {
      error_code            = custom_error_response.value
      error_caching_min_ttl = 0
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = var.api_viewer_certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2025"
  }

  tags = {
    Name = "${var.name_prefix}-api-cdn"
  }
}

resource "cloudflare_dns_record" "api" {
  zone_id = var.cloudflare_zone_id
  name    = var.api_domain
  type    = "CNAME"
  content = aws_cloudfront_distribution.api.domain_name
  ttl     = 1
  proxied = false
}

# Assets CloudFront Settings

resource "aws_cloudfront_cache_policy" "assets" {
  name        = "${var.name_prefix}-assets-cache-policy"
  min_ttl     = 0
  default_ttl = 0
  max_ttl     = 31536000

  parameters_in_cache_key_and_forwarded_to_origin {
    enable_accept_encoding_brotli = true
    enable_accept_encoding_gzip   = true

    cookies_config {
      cookie_behavior = "none"
    }

    headers_config {
      header_behavior = "none"
    }

    query_strings_config {
      query_string_behavior = "none"
    }
  }
}

resource "aws_cloudfront_origin_access_control" "assets" {
  name                              = "${var.name_prefix}-assets-oac"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_distribution" "assets" {
  comment         = "${var.name_prefix} assets distribution"
  enabled         = true
  is_ipv6_enabled = true
  http_version    = "http2and3"
  aliases         = [var.assets_domain]

  origin {
    domain_name              = var.assets_bucket_regional_domain_name
    origin_id                = local.assets_origin_id
    origin_access_control_id = aws_cloudfront_origin_access_control.assets.id
  }

  default_cache_behavior {
    target_origin_id           = local.assets_origin_id
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = aws_cloudfront_cache_policy.assets.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.hsts.id
  }

  dynamic "custom_error_response" {
    for_each = local.error_response_codes

    content {
      error_code            = custom_error_response.value
      error_caching_min_ttl = 0
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = var.assets_viewer_certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2025"
  }

  tags = {
    Name = "${var.name_prefix}-assets-cdn"
  }
}

data "aws_iam_policy_document" "assets_bucket_permissions_policy" {
  statement {
    sid     = "DenyInsecureTransport"
    effect  = "Deny"
    actions = ["s3:*"]

    principals {
      type        = "*"
      identifiers = ["*"]
    }

    resources = [
      var.assets_bucket_arn,
      local.asset_objects_arn,
    ]

    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }

  statement {
    sid     = "AllowCloudFrontOACReadOnly"
    effect  = "Allow"
    actions = ["s3:GetObject"]

    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }

    resources = [local.asset_objects_arn]

    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.assets.arn]
    }
  }
}

resource "aws_s3_bucket_policy" "assets" {
  bucket = var.assets_bucket_id
  policy = data.aws_iam_policy_document.assets_bucket_permissions_policy.json
}

resource "cloudflare_dns_record" "assets" {
  zone_id = var.cloudflare_zone_id
  name    = var.assets_domain
  type    = "CNAME"
  content = aws_cloudfront_distribution.assets.domain_name
  ttl     = 1
  proxied = false
}
