resource "terraform_data" "publish_api_images" {
  triggers_replace = [
    var.ecr_repository_name,
    var.aws_region,
    var.release_sha,
  ]

  provisioner "local-exec" {
    command = "node \"$PUBLISH_IMAGES_SCRIPT\" --repository-name \"$ECR_REPOSITORY_NAME\" --region \"$AWS_REGION\" --sha \"$RELEASE_SHA\" --images api,otel-collector,fluent-bit >/dev/null"

    environment = {
      PUBLISH_IMAGES_SCRIPT = var.publish_images_script_path
      ECR_REPOSITORY_NAME   = var.ecr_repository_name
      AWS_REGION            = var.aws_region
      RELEASE_SHA           = var.release_sha
    }
  }
}

data "aws_ecr_image" "api" {
  repository_name = var.ecr_repository_name
  image_tag       = "api-${var.release_sha}"

  depends_on = [terraform_data.publish_api_images]
}

data "aws_ecr_image" "otel_collector" {
  repository_name = var.ecr_repository_name
  image_tag       = "otel-collector-${var.release_sha}"

  depends_on = [terraform_data.publish_api_images]
}

data "aws_ecr_image" "fluent_bit" {
  repository_name = var.ecr_repository_name
  image_tag       = "fluent-bit-${var.release_sha}"

  depends_on = [terraform_data.publish_api_images]
}

resource "aws_cloudwatch_log_group" "api_fluent_bit" {
  name              = "/ecs/${var.api_task_family}/fluent-bit"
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

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }

  container_definitions = jsonencode([
    {
      name      = "fluent-bit"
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
      name      = "otel-collector"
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
          containerName = "fluent-bit"
          condition     = "START"
        },
      ]

      environment = [
        {
          name  = "OTEL_COLLECTOR_LISTEN_ADDRESS"
          value = "127.0.0.1:4318"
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
      name      = "api"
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
          containerName = "fluent-bit"
          condition     = "START"
        },
        {
          containerName = "otel-collector"
          condition     = "START"
        },
      ]

      healthCheck = {
        command     = ["CMD-SHELL", "wget -q --tries=1 --spider http://127.0.0.1:${var.api_env.PORT}/api/health/live || exit 1"]
        interval    = 20
        timeout     = 10
        retries     = 2
        startPeriod = 30
      }

      environment = local.api_env_normalized
      secrets     = local.api_secrets

      logConfiguration = {
        logDriver = "awsfirelens"
        options   = {}
      }
    },
  ])
}
