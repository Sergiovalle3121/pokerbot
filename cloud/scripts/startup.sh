#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

readonly METADATA_ROOT="http://metadata.google.internal/computeMetadata/v1/instance/attributes"

metadata() {
  curl --fail --silent --show-error --connect-timeout 3 --max-time 10 \
    -H "Metadata-Flavor: Google" "${METADATA_ROOT}/$1"
}

PHASE="$(metadata pokerlab-phase)"
RUN_ID="$(metadata pokerlab-run-id)"
IMAGE="$(metadata pokerlab-container-image)"
CHECKPOINT_URI="$(metadata pokerlab-checkpoint-uri)"
RESUME_FROM="$(metadata pokerlab-resume-from 2>/dev/null || true)"

case "${PHASE}" in
  pilot|main|attackers|evaluation) ;;
  *) echo "Invalid training phase" >&2; exit 64 ;;
esac
[[ "${RUN_ID}" =~ ^[a-z][a-z0-9-]{2,62}$ ]] || { echo "Invalid run id" >&2; exit 64; }
[[ "${IMAGE}" =~ ^[a-z0-9][a-z0-9._/:@-]*@sha256:[0-9a-f]{64}$ ]] || {
  echo "Container must be pinned by digest" >&2; exit 64;
}
[[ "${CHECKPOINT_URI}" =~ ^gs://[a-z0-9][a-z0-9._-]{2,62}/[A-Za-z0-9._/-]+$ ]] || {
  echo "Invalid checkpoint URI" >&2; exit 64;
}
if [[ -n "${RESUME_FROM}" ]]; then
  [[ "${RESUME_FROM}" =~ ^gs://[a-z0-9][a-z0-9._-]{2,62}/[A-Za-z0-9._/-]+$ ]] || {
    echo "Invalid resume URI" >&2; exit 64;
  }
fi

readonly DATA_ROOT="/mnt/disks/pokerlab"
readonly RUN_ROOT="${DATA_ROOT}/runs/${RUN_ID}"
readonly SYNC_INTERVAL_SECONDS=300
install -d -m 0700 "${DATA_ROOT}"
install -d -m 0700 "${RUN_ROOT}"

docker_pid=""
sync_supervisor_pid=""
final_sync_done=0

sync_once() {
  # Checkpoints are published locally with atomic renames. rsync may observe an
  # older complete checkpoint, but never needs credentials in argv or files.
  sync
  gcloud storage rsync --recursive "${RUN_ROOT}" "${CHECKPOINT_URI}"
}

periodic_sync() {
  local child_pid=""
  trap '
    if [[ -n "${child_pid}" ]] && kill -0 "${child_pid}" 2>/dev/null; then
      kill "${child_pid}" 2>/dev/null || true
      wait "${child_pid}" 2>/dev/null || true
    fi
    exit 0
  ' TERM INT

  while kill -0 "${docker_pid}" 2>/dev/null; do
    sleep "${SYNC_INTERVAL_SECONDS}" &
    child_pid=$!
    if ! wait "${child_pid}"; then
      exit 0
    fi
    child_pid=""
    kill -0 "${docker_pid}" 2>/dev/null || break

    sync
    gcloud storage rsync --recursive "${RUN_ROOT}" "${CHECKPOINT_URI}" &
    child_pid=$!
    if ! wait "${child_pid}"; then
      echo "Periodic checkpoint sync failed; training continues and final sync will retry" >&2
    fi
    child_pid=""
  done
}

stop_periodic_sync() {
  if [[ -n "${sync_supervisor_pid}" ]] && kill -0 "${sync_supervisor_pid}" 2>/dev/null; then
    kill "${sync_supervisor_pid}" 2>/dev/null || true
    wait "${sync_supervisor_pid}" 2>/dev/null || true
  fi
  sync_supervisor_pid=""
}

cleanup() {
  local exit_status=$?
  trap - EXIT INT TERM
  set +e
  stop_periodic_sync
  if [[ -n "${docker_pid}" ]] && kill -0 "${docker_pid}" 2>/dev/null; then
    kill "${docker_pid}" 2>/dev/null || true
    wait "${docker_pid}" 2>/dev/null || true
  fi
  docker rm --force "${RUN_ID}" >/dev/null 2>&1 || true
  if (( final_sync_done == 0 )); then
    sync_once || echo "Final checkpoint sync failed during cleanup" >&2
  fi
  shutdown -h now >/dev/null 2>&1 || true
  exit "${exit_status}"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

RESUME_LOCAL=""
if [[ -n "${RESUME_FROM}" ]]; then
  RESUME_LOCAL="${DATA_ROOT}/resume"
  install -d -m 0700 "${RESUME_LOCAL}"
  gcloud storage cp --recursive "${RESUME_FROM}" "${RESUME_LOCAL}/"
fi

docker_args=(
  run --pull=always --rm --gpus all
  --name "${RUN_ID}"
  --security-opt no-new-privileges
  --cap-drop ALL
  --shm-size 8g
  --mount "type=bind,source=${DATA_ROOT},target=/data"
  --env "POKERLAB_PHASE=${PHASE}"
  --env "POKERLAB_RUN_ID=${RUN_ID}"
  --env "POKERLAB_CHECKPOINT_URI=${CHECKPOINT_URI}"
  --env "POKERLAB_DATA_ROOT=/data"
  --env "POKERLAB_DEVICE=cuda"
)
if [[ -n "${RESUME_LOCAL}" ]]; then
  docker_args+=(--env "POKERLAB_RESUME_LOCAL=/data/resume")
fi
docker_args+=("${IMAGE}" pokerlab-train train-phase --phase "${PHASE}" --data-root /data)

docker_status=0
docker "${docker_args[@]}" &
docker_pid=$!
periodic_sync &
sync_supervisor_pid=$!
wait "${docker_pid}" || docker_status=$?
docker_pid=""
stop_periodic_sync

upload_status=0
if sync_once; then
  final_sync_done=1
else
  upload_status=$?
fi
if (( docker_status != 0 )); then
  exit "${docker_status}"
fi
exit "${upload_status}"
