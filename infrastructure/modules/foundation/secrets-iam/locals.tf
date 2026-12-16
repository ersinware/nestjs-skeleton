locals {
  name_prefix     = "${var.project}-${var.environment}"
  ssm_path_prefix = "/${var.project}/${var.environment}"

  ssm_parameter_paths = {
    db_master_password             = "${local.ssm_path_prefix}/db/master-password"
    db_migration_url               = "${local.ssm_path_prefix}/db/migration-url"
    db_runtime_url                 = "${local.ssm_path_prefix}/db/runtime-url"
    db_replica_url                 = "${local.ssm_path_prefix}/db/replica-url"
    app_hashing_key                = "${local.ssm_path_prefix}/app/hashing-key"
    app_jwt_access_secret          = "${local.ssm_path_prefix}/app/jwt-access-secret"
    app_jwt_refresh_secret         = "${local.ssm_path_prefix}/app/jwt-refresh-secret"
    app_jwt_invite_secret          = "${local.ssm_path_prefix}/app/jwt-invite-secret"
    app_jwt_activation_secret      = "${local.ssm_path_prefix}/app/jwt-activation-secret"
    app_jwt_upload_secret          = "${local.ssm_path_prefix}/app/jwt-upload-secret"
    app_jwt_email_confirm_secret   = "${local.ssm_path_prefix}/app/jwt-email-confirm-secret"
    app_email_api_key              = "${local.ssm_path_prefix}/app/email-api-key"
    app_sentry_dsn                 = "${local.ssm_path_prefix}/app/sentry-dsn"
    observability_loki_token       = "${local.ssm_path_prefix}/observability/loki-token"
    observability_loki_host        = "${local.ssm_path_prefix}/observability/loki-host"
    observability_loki_instance_id = "${local.ssm_path_prefix}/observability/loki-instance-id"
    observability_otlp_headers     = "${local.ssm_path_prefix}/observability/otlp-headers"
    observability_otlp_endpoint    = "${local.ssm_path_prefix}/observability/otlp-endpoint"
  }

  ssm_parameter_arns = {
    for key, path in local.ssm_parameter_paths :
    key => "arn:aws:ssm:${var.aws_region}:${var.account}:parameter${path}"
  }
}
