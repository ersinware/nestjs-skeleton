locals {
  fluent_bit_container_name     = "fluent-bit"
  otel_collector_container_name = "otel-collector"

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
      STORAGE_REGION        = var.storage_region
    },
  )
}

resource "terraform_data" "publish_api_images" {
  triggers_replace = [
    var.ecr_repository_name,
    var.aws_region,
    var.release_sha,
  ]

  provisioner "local-exec" {
    command = "node \"$PUBLISH_IMAGES_SCRIPT\" --repository-name \"$ECR_REPOSITORY_NAME\" --region \"$AWS_REGION\" --sha \"$RELEASE_SHA\" --images \"$IMAGE_TYPES\" >/dev/null"

    environment = {
      IMAGE_TYPES           = join(",", [var.image_types.api, var.image_types.otel_collector, var.image_types.fluent_bit])
      PUBLISH_IMAGES_SCRIPT = var.publish_images_script_path
      ECR_REPOSITORY_NAME   = var.ecr_repository_name
      AWS_REGION            = var.aws_region
      RELEASE_SHA           = var.release_sha
    }
  }
}

data "aws_ecr_image" "api" {
  repository_name = var.ecr_repository_name
  image_tag       = "${var.image_types.api}-${var.release_sha}"

  depends_on = [terraform_data.publish_api_images]
}

data "aws_ecr_image" "otel_collector" {
  repository_name = var.ecr_repository_name
  image_tag       = "${var.image_types.otel_collector}-${var.release_sha}"

  depends_on = [terraform_data.publish_api_images]
}

data "aws_ecr_image" "fluent_bit" {
  repository_name = var.ecr_repository_name
  image_tag       = "${var.image_types.fluent_bit}-${var.release_sha}"

  depends_on = [terraform_data.publish_api_images]
}

resource "aws_cloudwatch_log_group" "api_fluent_bit" {
  name              = "${var.log_group_prefix}api/fluent-bit"
  retention_in_days = 14
}

resource "aws_ecs_task_definition" "api" {
  family                   = var.api_task_family
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = "1024"
  memory                   = "2048"
  execution_role_arn       = var.execution_role_arn
  task_role_arn            = var.task_role_arn
  skip_destroy             = true

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }

  container_definitions = jsonencode([
    {
      name      = local.fluent_bit_container_name
      image     = "${var.ecr_repository_url}@${data.aws_ecr_image.fluent_bit.image_digest}"
      essential = true
      user      = "10002:10002"
      cpu       = 77
      memory    = 256

      linuxParameters = {
        capabilities = {
          add  = []
          drop = ["ALL"]
        }
      }

      firelensConfiguration = {
        type = "fluentbit"
      }

      environment = [
        {
          name  = "OTEL_SERVICE_NAME"
          value = var.api_env.OTEL_SERVICE_NAME
        },
        {
          name  = "DEPLOYMENT_ENVIRONMENT_NAME"
          value = var.environment
        },
      ]

      secrets = [
        {
          name      = "GRAFANA_CLOUD_LOKI_HOST"
          valueFrom = var.ssm_parameter_arns.observability_loki_host
        },
        {
          name      = "GRAFANA_CLOUD_LOKI_INSTANCE_ID"
          valueFrom = var.ssm_parameter_arns.observability_loki_instance_id
        },
        {
          name      = "GRAFANA_CLOUD_LOKI_TOKEN"
          valueFrom = var.ssm_parameter_arns.observability_loki_token
        },
      ]

      logConfiguration = {
        logDriver = "awslogs"
        options = {
          awslogs-group         = aws_cloudwatch_log_group.api_fluent_bit.name
          awslogs-region        = var.aws_region
          awslogs-stream-prefix = "fluent-bit"
          mode                  = "non-blocking"
        }
      }
    },
    {
      name      = local.otel_collector_container_name
      image     = "${var.ecr_repository_url}@${data.aws_ecr_image.otel_collector.image_digest}"
      essential = true
      user      = "10001:10001"
      cpu       = 77
      memory    = 256

      linuxParameters = {
        capabilities = {
          add  = []
          drop = ["ALL"]
        }
      }

      dependsOn = [
        {
          containerName = local.fluent_bit_container_name
          condition     = "START"
        },
      ]

      environment = [
        {
          name  = "OTEL_COLLECTOR_LISTEN_ADDRESS"
          value = var.otel_collector_address
        },
        {
          name  = "GOMEMLIMIT"
          value = "160MiB"
        },
      ]

      secrets = [
        {
          name      = "GRAFANA_CLOUD_OTLP_ENDPOINT"
          valueFrom = var.ssm_parameter_arns.observability_otlp_endpoint
        },
        {
          name      = "GRAFANA_CLOUD_OTLP_HEADERS"
          valueFrom = var.ssm_parameter_arns.observability_otlp_headers
        },
      ]

      logConfiguration = {
        logDriver = "awsfirelens"
        options   = {}
      }
    },
    {
      name      = local.api_container_name
      image     = "${var.ecr_repository_url}@${data.aws_ecr_image.api.image_digest}"
      essential = true
      user      = "1000:1000"
      cpu       = 870

      linuxParameters = {
        capabilities = {
          add  = []
          drop = ["ALL"]
        }
      }

      portMappings = [
        {
          containerPort = var.api_env.PORT
          protocol      = "tcp"
        },
      ]

      dependsOn = [
        {
          containerName = local.fluent_bit_container_name
          condition     = "START"
        },
        {
          containerName = local.otel_collector_container_name
          condition     = "START"
        },
      ]

      healthCheck = {
        command     = ["CMD-SHELL", "wget -q --tries=1 --spider http://127.0.0.1:${var.api_env.PORT}${var.liveness_path} || exit 1"]
        interval    = 20
        timeout     = 10
        retries     = 2
        startPeriod = 30
      }

      environment = [
        for key in sort(keys(local.api_env_map)) : {
          name  = key
          value = tostring(local.api_env_map[key])
        }
      ]

      secrets = [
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

      logConfiguration = {
        logDriver = "awsfirelens"
        options   = {}
      }
    },
  ])
}
