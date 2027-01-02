#!/bin/sh
# Clone the target SDK repository and push generated API client types.
set -eu

export GIT_TERMINAL_PROMPT=0
CRED_HELPER='!f() { echo "username=x-access-token"; echo "password=${SDK_REPO_PAT}"; }; f'

git -c credential.helper="${CRED_HELPER}" clone "https://${SDK_REPO}" sdk-repo
cd sdk-repo

git checkout -B "${BRANCH_NAME}"

git rm -f --ignore-unmatch api-client.ts 'api-client-v*.ts' > /dev/null 2>&1 || true
cp ../dist/docs/api-client-v*.ts ./

git add -- 'api-client-v*.ts'

if git diff --cached --quiet; then
    echo "No changes in API client. Skipping push."
else
    git -c user.name="github-actions[bot]" -c user.email="github-actions[bot]@users.noreply.github.com" \
        commit -m "chore: update API client types [skip ci]"
    git -c credential.helper="${CRED_HELPER}" push origin "${BRANCH_NAME}"
fi
