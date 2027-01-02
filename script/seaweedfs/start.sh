#!/bin/sh
# Start SeaweedFS with the local S3 configuration and print its container ID.
set -eu

storage_container=$(docker create \
    --network host \
    chrislusf/seaweedfs:4.48@sha256:4e61d15fd35994cb1e43e1e553dff106794841fd9a99ade2fc8c8bfce4d7872d \
    server -ip=127.0.0.1 -ip.bind=0.0.0.0 -master.telemetry=false -filer -s3 \
    -s3.config=/etc/seaweedfs/s3.json -s3.port.iceberg=0 -s3.port.lance=0)

ready=0
cleanup() {
    if [ "$ready" -eq 0 ]; then
        docker rm -fv "$storage_container" > /dev/null 2>&1 || true
    fi
}
trap cleanup EXIT

docker cp script/seaweedfs/s3.json "$storage_container:/etc/seaweedfs/s3.json"
docker start "$storage_container" > /dev/null
curl --retry 30 --retry-delay 1 --retry-connrefused --retry-max-time 30 --connect-timeout 1 --silent --show-error --output /dev/null http://127.0.0.1:8333/

ready=1
printf '%s\n' "$storage_container"
