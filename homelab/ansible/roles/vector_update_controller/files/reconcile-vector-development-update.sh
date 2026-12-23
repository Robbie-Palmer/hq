#!/usr/bin/env bash
set -euo pipefail

repository_url=${VECTOR_UPDATE_REPOSITORY_URL:-https://github.com/Robbie-Palmer/hq.git}
branch=${VECTOR_UPDATE_BRANCH:-main}
state_directory=${VECTOR_UPDATE_STATE_DIRECTORY:-/var/lib/vector-update-controller}
apply_script=${VECTOR_UPDATE_APPLY_SCRIPT:-/usr/local/lib/vector-update-controller/apply-vector-development-update}
source_directory=${VECTOR_UPDATE_SOURCE_DIRECTORY:-}
force=${VECTOR_UPDATE_FORCE:-0}
dry_run=0

while (($# > 0)); do
  case $1 in
    --apply-script)
      apply_script=${2:?--apply-script requires a path}
      shift 2
      ;;
    --branch)
      branch=${2:?--branch requires a name}
      shift 2
      ;;
    --dry-run)
      dry_run=1
      shift
      ;;
    --force)
      force=1
      shift
      ;;
    --repository-url)
      repository_url=${2:?--repository-url requires a URL}
      shift 2
      ;;
    --source-directory)
      source_directory=${2:?--source-directory requires a path}
      shift 2
      ;;
    --state-directory)
      state_directory=${2:?--state-directory requires a path}
      shift 2
      ;;
    *)
      echo "unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

if [[ ${force} != 0 && ${force} != 1 ]]; then
  echo "VECTOR_UPDATE_FORCE must be 0 or 1" >&2
  exit 2
fi
if [[ ! ${branch} =~ ^[A-Za-z0-9._/-]+$ || ${branch} == /* || ${branch} == *..* ]]; then
  echo "the configured branch name is invalid" >&2
  exit 2
fi

for command in flock git jq mktemp; do
  if ! command -v "${command}" >/dev/null 2>&1; then
    echo "${command} is required by the Vector update reconciler" >&2
    exit 1
  fi
done
if [[ ! -x ${apply_script} ]]; then
  echo "the Vector update apply script is not executable: ${apply_script}" >&2
  exit 1
fi

install -d -m 700 "${state_directory}"
lock_file=${state_directory}/reconcile.lock
exec 9>"${lock_file}"
if ! flock -n 9; then
  echo "another Vector update reconciliation is running"
  exit 0
fi

state_file=${state_directory}/state.json
last_attempted_source_revision=
last_attempted_at=
last_successful_relevant_revision=
last_successful_source_revision=
last_successful_at=
previous_status=

if [[ -e ${state_file} ]]; then
  if ! jq -e '
    .schemaVersion == 1
    and (.lastAttemptedSourceRevision | type == "string")
    and (.lastAttemptedAt | type == "string")
    and (.lastSuccessfulRelevantRevision | type == "string")
    and (.lastSuccessfulSourceRevision | type == "string")
    and (.lastSuccessfulAt | type == "string")
    and (.status | type == "string")
  ' "${state_file}" >/dev/null; then
    echo "the Vector update state file is invalid" >&2
    exit 1
  fi
  last_attempted_source_revision=$(jq -r .lastAttemptedSourceRevision "${state_file}")
  last_attempted_at=$(jq -r .lastAttemptedAt "${state_file}")
  last_successful_relevant_revision=$(jq -r .lastSuccessfulRelevantRevision "${state_file}")
  last_successful_source_revision=$(jq -r .lastSuccessfulSourceRevision "${state_file}")
  last_successful_at=$(jq -r .lastSuccessfulAt "${state_file}")
  previous_status=$(jq -r .status "${state_file}")
fi

now_iso() {
  date -u +%Y-%m-%dT%H:%M:%SZ
}

write_state() {
  local status=$1
  local observed_source_revision=$2
  local observed_relevant_revision=$3
  local message=$4
  local temporary_state

  temporary_state=$(mktemp "${state_directory}/state.json.XXXXXX")
  jq -n \
    --arg status "${status}" \
    --arg observed_source_revision "${observed_source_revision}" \
    --arg observed_relevant_revision "${observed_relevant_revision}" \
    --arg last_attempted_source_revision "${last_attempted_source_revision}" \
    --arg last_attempted_at "${last_attempted_at}" \
    --arg last_successful_relevant_revision "${last_successful_relevant_revision}" \
    --arg last_successful_source_revision "${last_successful_source_revision}" \
    --arg last_successful_at "${last_successful_at}" \
    --arg reconciled_at "$(now_iso)" \
    --arg message "${message}" \
    '{
      schemaVersion: 1,
      status: $status,
      observedSourceRevision: $observed_source_revision,
      observedRelevantRevision: $observed_relevant_revision,
      lastAttemptedSourceRevision: $last_attempted_source_revision,
      lastAttemptedAt: $last_attempted_at,
      lastSuccessfulRelevantRevision: $last_successful_relevant_revision,
      lastSuccessfulSourceRevision: $last_successful_source_revision,
      lastSuccessfulAt: $last_successful_at,
      reconciledAt: $reconciled_at,
      message: $message
    }' >"${temporary_state}"
  chmod 600 "${temporary_state}"
  mv -f "${temporary_state}" "${state_file}"
}

managed_checkout=
bare_repository=${state_directory}/repository.git

cleanup() {
  if [[ -n ${managed_checkout} ]]; then
    git --git-dir="${bare_repository}" worktree remove --force "${managed_checkout}" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT HUP INT TERM

if [[ -n ${source_directory} ]]; then
  if [[ ! -d ${source_directory} ]] || ! git -C "${source_directory}" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo "the supplied source directory is not a Git worktree" >&2
    exit 1
  fi
  checkout=$(cd -- "${source_directory}" && pwd)
  source_revision=$(git -C "${checkout}" rev-parse --verify HEAD)
  if [[ -n $(git -C "${checkout}" status --porcelain) ]]; then
    echo "the supplied source directory must have no tracked or untracked changes" >&2
    exit 1
  fi
else
  if [[ ! -d ${bare_repository} ]]; then
    git clone --bare --filter=blob:none "${repository_url}" "${bare_repository}"
  fi
  configured_url=$(git --git-dir="${bare_repository}" remote get-url origin)
  if [[ ${configured_url} != "${repository_url}" ]]; then
    echo "the cached repository origin does not match the configured URL" >&2
    exit 1
  fi
  git --git-dir="${bare_repository}" fetch --prune origin \
    "+refs/heads/${branch}:refs/remotes/origin/${branch}"
  source_revision=$(git --git-dir="${bare_repository}" rev-parse --verify "refs/remotes/origin/${branch}^{commit}")
  checkout_candidate=$(mktemp -d "${state_directory}/checkout.XXXXXX")
  rmdir "${checkout_candidate}"
  managed_checkout=${checkout_candidate}
  git --git-dir="${bare_repository}" worktree add --detach "${managed_checkout}" "${source_revision}" >/dev/null
  checkout=${managed_checkout}
fi

manifest=${checkout}/homelab/vector-development-update-paths.txt
if [[ ! -f ${manifest} ]]; then
  write_state inactive "${source_revision}" "" "activation manifest is not present on ${branch}"
  echo "Vector update reconciliation is inactive until the activation manifest reaches ${branch}"
  exit 0
fi

watched_paths=()
while IFS= read -r path || [[ -n ${path} ]]; do
  [[ -z ${path} || ${path} == \#* ]] && continue
  if [[ ${path} == /* || ${path} == *..* || ! ${path} =~ ^[A-Za-z0-9._/-]+$ ]]; then
    echo "invalid watched path in ${manifest}: ${path}" >&2
    exit 1
  fi
  watched_paths+=("${path}")
done <"${manifest}"
if ((${#watched_paths[@]} == 0)); then
  echo "the Vector update activation manifest contains no watched paths" >&2
  exit 1
fi

relevant_revision=$(git -C "${checkout}" log -1 --format=%H -- "${watched_paths[@]}")
if [[ ! ${relevant_revision} =~ ^[0-9a-f]{40}$ ]]; then
  echo "could not resolve the latest Vector-relevant revision" >&2
  exit 1
fi

if [[ ${force} == 0 \
  && ${relevant_revision} == "${last_successful_relevant_revision}" \
  && ${previous_status} != failed \
  && ${previous_status} != applying \
  && ! -e ${state_directory}/restore-powered-off ]]; then
  write_state current "${source_revision}" "${relevant_revision}" "no Vector-relevant change"
  echo "Vector already has the latest relevant revision ${relevant_revision}"
  exit 0
fi

if [[ ${dry_run} == 1 ]]; then
  write_state pending "${source_revision}" "${relevant_revision}" "a Vector update would run"
  echo "Vector would update to source ${source_revision} for relevant revision ${relevant_revision}"
  exit 0
fi

last_attempted_source_revision=${source_revision}
last_attempted_at=$(now_iso)
write_state applying "${source_revision}" "${relevant_revision}" "Vector update started"

if "${apply_script}" \
  --source-directory "${checkout}" \
  --source-revision "${source_revision}"; then
  last_successful_relevant_revision=${relevant_revision}
  last_successful_source_revision=${source_revision}
  last_successful_at=$(now_iso)
  write_state current "${source_revision}" "${relevant_revision}" "Vector update passed its health check"
  echo "Vector updated successfully to ${source_revision}"
else
  status=$?
  write_state failed "${source_revision}" "${relevant_revision}" "Vector update failed with status ${status}"
  exit "${status}"
fi
