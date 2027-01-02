data "aws_iam_role" "ecs_db_bootstrap_execution" {
  name = var.db_bootstrap_execution_role_name
}

data "aws_iam_role" "ecs_migration_execution" {
  name = var.migration_execution_role_name
}

data "aws_iam_role" "ecs_migration" {
  name = var.migration_task_role_name
}

resource "aws_ecs_cluster" "main" {
  name = var.cluster_name

  setting {
    name  = "containerInsights"
    value = "enhanced"
  }
}

resource "aws_ecs_cluster_capacity_providers" "main" {
  cluster_name       = aws_ecs_cluster.main.name
  capacity_providers = [var.capacity_provider]

  default_capacity_provider_strategy {
    capacity_provider = var.capacity_provider
    weight            = 1
  }
}

resource "terraform_data" "publish_migration_images" {
  triggers_replace = [
    var.ecr_repository_name,
    var.aws_region,
    var.release_sha,
  ]

  provisioner "local-exec" {
    command = "node \"$PUBLISH_IMAGES_SCRIPT\" --repository-name \"$ECR_REPOSITORY_NAME\" --region \"$AWS_REGION\" --sha \"$RELEASE_SHA\" --images \"$IMAGE_TYPES\" >/dev/null"

    environment = {
      IMAGE_TYPES           = join(",", [var.image_types.migration, var.image_types.fluent_bit])
      PUBLISH_IMAGES_SCRIPT = var.publish_images_script_path
      ECR_REPOSITORY_NAME   = var.ecr_repository_name
      AWS_REGION            = var.aws_region
      RELEASE_SHA           = var.release_sha
    }
  }
}

data "aws_ecr_image" "migration" {
  repository_name = var.ecr_repository_name
  image_tag       = "${var.image_types.migration}-${var.release_sha}"

  depends_on = [terraform_data.publish_migration_images]
}

data "aws_ecr_image" "fluent_bit" {
  repository_name = var.ecr_repository_name
  image_tag       = "${var.image_types.fluent_bit}-${var.release_sha}"

  depends_on = [terraform_data.publish_migration_images]
}

resource "aws_cloudwatch_log_group" "db_bootstrap_fluent_bit" {
  name              = "${var.log_group_prefix}db-bootstrap/fluent-bit"
  retention_in_days = 14
}

resource "aws_ecs_task_definition" "db_bootstrap" {
  family                   = var.db_bootstrap_task_family
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = "512"
  memory                   = "1024"
  execution_role_arn       = data.aws_iam_role.ecs_db_bootstrap_execution.arn
  task_role_arn            = data.aws_iam_role.ecs_migration.arn
  skip_destroy             = true

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }

  container_definitions = jsonencode([
    {
      name      = var.image_types.fluent_bit
      image     = "${var.ecr_repository_url}@${data.aws_ecr_image.fluent_bit.image_digest}"
      essential = true
      user      = "10002:10002"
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
          value = var.otel_service_name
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
          awslogs-group         = aws_cloudwatch_log_group.db_bootstrap_fluent_bit.name
          awslogs-region        = var.aws_region
          awslogs-stream-prefix = "fluent-bit"
          mode                  = "non-blocking"
        }
      }
    },
    {
      name      = var.image_types.migration
      image     = "${var.ecr_repository_url}@${data.aws_ecr_image.migration.image_digest}"
      essential = true
      command   = ["npm", "run", "db:bootstrap"]
      user      = "10001:10001"

      linuxParameters = {
        capabilities = {
          add  = []
          drop = ["ALL"]
        }
      }

      dependsOn = [
        {
          containerName = var.image_types.fluent_bit
          condition     = "START"
        },
      ]

      environment = [
        {
          name  = "NODE_ENV"
          value = var.environment
        },
        {
          name  = "DB_HOST"
          value = var.db_host
        },
        {
          name  = "DB_PORT"
          value = tostring(var.db_port)
        },
        {
          name  = "DB_NAME"
          value = var.db_name
        },
        {
          name  = "DB_MASTER_USERNAME"
          value = var.db_master_username
        },
      ]

      secrets = [
        {
          name      = "DB_MASTER_PASSWORD"
          valueFrom = var.ssm_parameter_arns.db_master_password
        },
        {
          name      = "DB_MIGRATION_URL"
          valueFrom = var.ssm_parameter_arns.db_migration_url
        },
        {
          name      = "DATABASE_URL"
          valueFrom = var.ssm_parameter_arns.db_runtime_url
        },
        {
          name      = "DATABASE_REPLICA_URL"
          valueFrom = var.ssm_parameter_arns.db_replica_url
        },
      ]

      logConfiguration = {
        logDriver = "awsfirelens"
        options   = {}
      }
    },
  ])
}

resource "aws_cloudwatch_log_group" "migration_fluent_bit" {
  name              = "${var.log_group_prefix}migration/fluent-bit"
  retention_in_days = 14
}

resource "aws_ecs_task_definition" "migration" {
  family                   = var.migration_task_family
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = "512"
  memory                   = "1024"
  execution_role_arn       = data.aws_iam_role.ecs_migration_execution.arn
  task_role_arn            = data.aws_iam_role.ecs_migration.arn
  skip_destroy             = true

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }

  container_definitions = jsonencode([
    {
      name      = var.image_types.fluent_bit
      image     = "${var.ecr_repository_url}@${data.aws_ecr_image.fluent_bit.image_digest}"
      essential = true
      user      = "10002:10002"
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
          value = var.otel_service_name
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
          awslogs-group         = aws_cloudwatch_log_group.migration_fluent_bit.name
          awslogs-region        = var.aws_region
          awslogs-stream-prefix = "fluent-bit"
          mode                  = "non-blocking"
        }
      }
    },
    {
      name      = var.image_types.migration
      image     = "${var.ecr_repository_url}@${data.aws_ecr_image.migration.image_digest}"
      essential = true
      user      = "10001:10001"

      linuxParameters = {
        capabilities = {
          add  = []
          drop = ["ALL"]
        }
      }

      dependsOn = [
        {
          containerName = var.image_types.fluent_bit
          condition     = "START"
        },
      ]

      environment = [
        {
          name  = "NODE_ENV"
          value = var.environment
        },
      ]

      secrets = [
        {
          name      = "DATABASE_URL"
          valueFrom = var.ssm_parameter_arns.db_migration_url
        },
      ]

      logConfiguration = {
        logDriver = "awsfirelens"
        options   = {}
      }
    },
  ])
}
