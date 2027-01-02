#!/usr/bin/env bash
# Resolve the release commit SHA and verify it passed CI on main for workflow_dispatch.
set -euo pipefail

# Use workflow_run.head_sha so we deploy the exact commit that passed CI
# (main may have moved ahead while CI was running); workflow_dispatch has
# no workflow_run payload, so it uses github.sha and checks CI via API below.
if [ "${EVENT_NAME}" = 'workflow_run' ]; then
    RELEASE_SHA="${WORKFLOW_RUN_HEAD_SHA}"
else
    RELEASE_SHA="${DISPATCH_SHA}"
fi

if [ "${EVENT_NAME}" = 'workflow_dispatch' ]; then
    SUCCESS_COUNT="$(
        gh api "repos/${GITHUB_REPOSITORY}/actions/workflows/pipeline.yml/runs?branch=main&head_sha=${RELEASE_SHA}&status=completed" \
            --jq '[.workflow_runs[] | select(.conclusion == "success" and (.event == "push" or .event == "workflow_dispatch"))] | length'
    )"
    if [ "${SUCCESS_COUNT}" -lt 1 ]; then
        echo "Error: no successful CI workflow run found on main for commit ${RELEASE_SHA}." >&2
        
        exit 1
    fi
fi

echo "Verified release commit: ${RELEASE_SHA}" >&2
echo "${RELEASE_SHA}"
