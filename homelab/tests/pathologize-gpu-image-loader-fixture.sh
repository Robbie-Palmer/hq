#!/usr/bin/env bash
set -euo pipefail

command_name=$(basename -- "$0")

case "${command_name}" in
  docker)
    if [[ $1 == image && $2 == inspect ]]; then
      exit 0
    fi
    if [[ $1 == save ]]; then
      printf 'image-data\n'
      exit 0
    fi
    exit 2
    ;;
  gzip)
    cat
    ;;
  hostname)
    printf 'vector-development\n'
    ;;
  k3s)
    image=ghcr.io/robbie-palmer/pathologize-gpu-benchmark:0.2.0
    digest=sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
    reference=${image%:*}@${digest}

    if [[ $1 == kubectl ]]; then
      printf 'home'
      exit 0
    fi
    if [[ $1 == ctr && $2 == images && $3 == import ]]; then
      cat >/dev/null
      exit 0
    fi
    if [[ $1 == ctr && $2 == images && $3 == tag ]]; then
      [[ $4 == --force && $5 == "${image}" && $6 == "${reference}" ]]
      : >"${FAKE_K3S_ALIAS_MARKER:?}"
      exit 0
    fi
    if [[ $1 == ctr && $2 == images && $3 == list ]]; then
      printf 'REF TYPE DIGEST\n'
      if [[ $4 == "name==${image}" ]]; then
        printf '%s manifest %s\n' "${image}" "${digest}"
      elif [[ $4 == "name==${reference}" && -e ${FAKE_K3S_ALIAS_MARKER:?} ]]; then
        printf '%s manifest %s\n' "${reference}" "${FAKE_RESOLVED_DIGEST:-${digest}}"
      fi
      exit 0
    fi
    if [[ $1 == crictl && $2 == inspecti && $3 == "${reference}" ]]; then
      [[ ${FAKE_CRI_INSPECT_FAILURE:-false} != true ]]
      exit
    fi
    exit 2
    ;;
  ssh)
    remote_script=${!#}
    exec bash -c "${remote_script}"
    ;;
  ssh-keygen)
    exit 0
    ;;
  *)
    exit 2
    ;;
esac
