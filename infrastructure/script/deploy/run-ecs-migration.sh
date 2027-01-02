#!/usr/bin/env bash
set -euo pipefail

ACTIVE_TASKS="$(
    aws ecs list-tasks \
        --cluster "${ECS_CLUSTER_NAME}" \
        --family "${ECS_MIGRATION_TASK_FAMILY}" \
        --desired-status RUNNING \
        --query 'taskArns' \
        --output json
)"
ACTIVE_COUNT="$(echo "${ACTIVE_TASKS}" | jq 'length')"
if [ "${ACTIVE_COUNT}" -gt 0 ]; then
    echo "Error: found ${ACTIVE_COUNT} active migration task(s): ${ACTIVE_TASKS}" >&2

    exit 1
fi

SUBNET_IDS="$(
    aws ec2 describe-subnets \
        --filters "Name=tag:Name,Values=${ECS_SUBNET_NAME_PREFIX}-*" \
        --query 'Subnets[].SubnetId' \
        --output json | jq -r 'join(",")'
)"
if [ -z "${SUBNET_IDS}" ]; then
    echo "Error: no ECS subnets found matching prefix '${ECS_SUBNET_NAME_PREFIX}-*'." >&2

    exit 1
fi

MIGRATION_SG_ID="$(
    aws ec2 describe-security-groups \
        --filters "Name=group-name,Values=${ECS_MIGRATION_SECURITY_GROUP_NAME}" \
        --query 'SecurityGroups[0].GroupId' \
        --output text
)"
if [ -z "${MIGRATION_SG_ID}" ] || [ "${MIGRATION_SG_ID}" = 'None' ]; then
    echo "Error: migration security group '${ECS_MIGRATION_SECURITY_GROUP_NAME}' not found." >&2

    exit 1
fi

MIGRATION_CONTAINER="$(jq -er '.images.migration' infrastructure/config.json)"
FLUENT_BIT_CONTAINER="$(jq -er '.images.fluent_bit' infrastructure/config.json)"

NEW_TASK_DEF_JSON="$(
    aws ecs describe-task-definition \
        --task-definition "${ECS_MIGRATION_TASK_FAMILY}" \
        --query 'taskDefinition' \
        --output json |
        jq \
            --arg migration_container "${MIGRATION_CONTAINER}" \
            --arg fluent_bit_container "${FLUENT_BIT_CONTAINER}" \
            --arg migration_image "${MIGRATION_IMAGE_REF}" \
            --arg fluent_bit_image "${FLUENT_BIT_IMAGE_REF}" \
            'del(.taskDefinitionArn, .revision, .status, .requiresAttributes, .compatibilities, .registeredAt, .registeredBy, .deregisteredAt)
             | if ([.containerDefinitions[].name] | (index($migration_container) != null) and (index($fluent_bit_container) != null))
               then .
               else error("Expected migration task containers not found in task definition")
               end
             | .containerDefinitions |= map(
                 if .name == $migration_container then .image = $migration_image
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
echo "Registered migration task definition: ${TASK_DEF_ARN}"

TASK_ARN="$(
    aws ecs run-task \
        --cluster "${ECS_CLUSTER_NAME}" \
        --task-definition "${TASK_DEF_ARN}" \
        --capacity-provider-strategy 'capacityProvider=FARGATE,weight=1' \
        --network-configuration "awsvpcConfiguration={subnets=[${SUBNET_IDS}],securityGroups=[${MIGRATION_SG_ID}],assignPublicIp=DISABLED}" \
        --enable-ecs-managed-tags \
        --query 'tasks[0].taskArn' \
        --output text
)"
if [ -z "${TASK_ARN}" ] || [ "${TASK_ARN}" = 'None' ]; then
    echo "Error: failed to start migration task." >&2

    exit 1
fi
echo "Started migration task: ${TASK_ARN}"

aws ecs wait tasks-stopped --cluster "${ECS_CLUSTER_NAME}" --tasks "${TASK_ARN}"

EXIT_CODE="$(
    aws ecs describe-tasks \
        --cluster "${ECS_CLUSTER_NAME}" \
        --tasks "${TASK_ARN}" \
        --query "tasks[0].containers[?name=='${MIGRATION_CONTAINER}']|[0].exitCode" \
        --output text
)"
if [ "${EXIT_CODE}" != '0' ]; then
    STOPPED_REASON="$(
        aws ecs describe-tasks \
            --cluster "${ECS_CLUSTER_NAME}" \
            --tasks "${TASK_ARN}" \
            --query 'tasks[0].stoppedReason' \
            --output text
    )"
    echo "Error: migration task failed (exitCode=${EXIT_CODE}, stoppedReason=${STOPPED_REASON})." >&2
    
    exit 1
fi

echo "Migration task completed successfully with exitCode=0."
