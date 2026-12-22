locals {
  api_env_map = merge(
    var.api_env,
    {
      NODE_OPTIONS          = "--max-old-space-size=768"
      TRUST_PROXY           = var.trust_proxy
      API_PUBLIC_URL        = var.api_public_url
      REDIS_CACHE_HOST      = var.redis_cache_host
      REDIS_SESSION_HOST    = var.redis_session_host
      REDIS_RATE_LIMIT_HOST = var.redis_rate_limit_host
      STORAGE_BUCKET        = var.storage_bucket
    },
  )

  api_env_normalized = [
    for key in sort(keys(local.api_env_map)) : {
      name  = key
      value = tostring(local.api_env_map[key])
    }
  ]

  api_secrets = [
    # Database
    {
      name      = "DATABASE_URL"
      valueFrom = var.ssm_parameter_arns.db_runtime_url
    },
    {
      name      = "DATABASE_REPLICA_URL"
      valueFrom = var.ssm_parameter_arns.db_replica_url
    },

    # Auth & Hashing
    {
      name      = "HASHING_KEY"
      valueFrom = var.ssm_parameter_arns.app_hashing_key
    },
    {
      name      = "JWT_ACCESS_SECRET"
      valueFrom = var.ssm_parameter_arns.app_jwt_access_secret
    },
    {
      name      = "JWT_REFRESH_SECRET"
      valueFrom = var.ssm_parameter_arns.app_jwt_refresh_secret
    },
    {
      name      = "JWT_INVITE_SECRET"
      valueFrom = var.ssm_parameter_arns.app_jwt_invite_secret
    },
    {
      name      = "JWT_ACTIVATION_SECRET"
      valueFrom = var.ssm_parameter_arns.app_jwt_activation_secret
    },
    {
      name      = "JWT_UPLOAD_SECRET"
      valueFrom = var.ssm_parameter_arns.app_jwt_upload_secret
    },
    {
      name      = "JWT_EMAIL_CONFIRM_SECRET"
      valueFrom = var.ssm_parameter_arns.app_jwt_email_confirm_secret
    },

    # Email & Sentry
    {
      name      = "EMAIL_API_KEY"
      valueFrom = var.ssm_parameter_arns.app_email_api_key
    },
    {
      name      = "SENTRY_DSN"
      valueFrom = var.ssm_parameter_arns.app_sentry_dsn
    },
  ]
}
