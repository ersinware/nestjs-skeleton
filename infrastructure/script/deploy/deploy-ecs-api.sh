#!/usr/bin/env bash
set -euo pipefail

API_CONTAINER="$(jq -er '.images.api' infrastructure/config.json)"
OTEL_COLLECTOR_CONTAINER="$(jq -er '.images.otel_collector' infrastructure/config.json)"
FLUENT_BIT_CONTAINER="$(jq -er '.images.fluent_bit' infrastructure/config.json)"

NEW_TASK_DEF_JSON="$(
    aws ecs describe-task-definition \
        --task-definition "${ECS_API_TASK_FAMILY}" \
        --query 'taskDefinition' \
        --output json |
        jq \
            --arg api_container "${API_CONTAINER}" \
            --arg otel_container "${OTEL_COLLECTOR_CONTAINER}" \
            --arg fluent_bit_container "${FLUENT_BIT_CONTAINER}" \
            --arg api_image "${API_IMAGE_REF}" \
            --arg otel_image "${OTEL_COLLECTOR_IMAGE_REF}" \
            --arg fluent_bit_image "${FLUENT_BIT_IMAGE_REF}" \
            'del(.taskDefinitionArn, .revision, .status, .requiresAttributes, .compatibilities, .registeredAt, .registeredBy, .deregisteredAt)
             | if ([.containerDefinitions[].name] | (index($api_container) != null) and (index($otel_container) != null) and (index($fluent_bit_container) != null))
               then .
               else error("Expected API task containers not found in task definition")
               end
             | .containerDefinitions |= map(
                 if .name == $api_container then .image = $api_image
                 elif .name == $otel_container then .image = $otel_image
                 elif .name == $fluent_bit_container then .image = $fluent_bit_image
                 else .
                 end
             )'
)"

TASK_DEF_ARN="$(
    aws ecs register-task-definition \
        --cli-input-json "${NEW_TASK_DEF_JSON}" \
        --query 'taskDefinition.taskDefinitionArn' \
        --output text
)"
echo "Registered API task definition: ${TASK_DEF_ARN}"

aws ecs update-service \
    --cluster "${ECS_CLUSTER_NAME}" \
    --service "${ECS_API_SERVICE_NAME}" \
    --task-definition "${TASK_DEF_ARN}" \
    --force-new-deployment >/dev/null

aws ecs wait services-stable \
    --cluster "${ECS_CLUSTER_NAME}" \
    --services "${ECS_API_SERVICE_NAME}"

for _ in $(seq 1 24); do
    SERVICE_JSON="$(
        aws ecs describe-services \
            --cluster "${ECS_CLUSTER_NAME}" \
            --services "${ECS_API_SERVICE_NAME}" \
            --query 'services[0]' \
            --output json
    )"
    ROLLOUT_STATE="$(echo "${SERVICE_JSON}" | jq -er '.deployments[] | select(.status == "PRIMARY") | .rolloutState')"
    if [ "${ROLLOUT_STATE}" != 'IN_PROGRESS' ]; then
        break
    fi

    sleep 5
done

PRIMARY_TASK_DEF="$(echo "${SERVICE_JSON}" | jq -er '.deployments[] | select(.status == "PRIMARY") | .taskDefinition')"
DESIRED_COUNT="$(echo "${SERVICE_JSON}" | jq -er '.desiredCount')"
RUNNING_COUNT="$(echo "${SERVICE_JSON}" | jq -er '.runningCount')"
TARGET_GROUP_ARN="$(echo "${SERVICE_JSON}" | jq -er '.loadBalancers[0].targetGroupArn')"

if [ "${PRIMARY_TASK_DEF}" != "${TASK_DEF_ARN}" ]; then
    echo "Error: rollout mismatch or rollback detected (expected=${TASK_DEF_ARN}, actual=${PRIMARY_TASK_DEF})." >&2

    exit 1
fi

if [ "${ROLLOUT_STATE}" != 'COMPLETED' ]; then
    echo "Error: unexpected rolloutState '${ROLLOUT_STATE}'." >&2

    exit 1
fi

if [ "${DESIRED_COUNT}" -lt 1 ] || [ "${RUNNING_COUNT}" -ne "${DESIRED_COUNT}" ]; then
    echo "Error: service count mismatch (desired=${DESIRED_COUNT}, running=${RUNNING_COUNT})." >&2

    exit 1
fi

TARGET_HEALTH_JSON="$(
    aws elbv2 describe-target-health \
        --target-group-arn "${TARGET_GROUP_ARN}" \
        --output json
)"
HEALTHY_COUNT="$(echo "${TARGET_HEALTH_JSON}" | jq '[.TargetHealthDescriptions[] | select(.TargetHealth.State == "healthy")] | length')"
UNHEALTHY_COUNT="$(echo "${TARGET_HEALTH_JSON}" | jq '[.TargetHealthDescriptions[] | select(.TargetHealth.State != "healthy" and .TargetHealth.State != "draining")] | length')"

if [ "${HEALTHY_COUNT}" -lt "${DESIRED_COUNT}" ] || [ "${UNHEALTHY_COUNT}" -ne 0 ]; then
    echo "Error: ALB target health check failed (healthy=${HEALTHY_COUNT}, unhealthy=${UNHEALTHY_COUNT}, desired=${DESIRED_COUNT})." >&2
    
    exit 1
fi

echo "API rollout verified (taskDef=${TASK_DEF_ARN}, desired=${DESIRED_COUNT}, healthyTargets=${HEALTHY_COUNT})."
