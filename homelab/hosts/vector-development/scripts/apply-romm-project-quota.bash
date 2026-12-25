quota_state="${VECTOR_ROMM_PROJECT_QUOTA_LAYOUT_VERSION}:$(findmnt --noheadings --output UUID / | tr -d ' ')"
quota_state_file=/var/lib/vector-development/romm-project-quota-layout
if [[ "$(cat "${quota_state_file}" 2>/dev/null || true)" != "${quota_state}" ]]; then
  find "${VECTOR_ROMM_DATA_PATH}" -xdev ! -type l -exec chattr -p "${VECTOR_ROMM_PROJECT_ID}" {} +
fi

find "${VECTOR_ROMM_DATA_PATH}" -xdev -type d -exec chattr +P {} +
setquota --project "${VECTOR_ROMM_PROJECT_ID}" 0 "${VECTOR_ROMM_BLOCK_HARD_LIMIT}" 0 "${VECTOR_ROMM_INODE_HARD_LIMIT}" /

repquota --project --verbose --no-names --output=csv / \
  | awk -F, \
    -v romm_id="#${VECTOR_ROMM_PROJECT_ID}" \
    -v romm_blocks="${VECTOR_ROMM_BLOCK_HARD_LIMIT_KIB}" \
    -v romm_inodes="${VECTOR_ROMM_INODE_HARD_LIMIT}" '
      $1 == romm_id {
        romm_found = 1
        if ($6 != romm_blocks || $10 != romm_inodes) exit 1
      }
      END { if (!romm_found) exit 1 }
    '

quota_state_tmp="$(mktemp "${quota_state_file}.XXXXXX")"
trap 'rm -f -- "${quota_state_tmp}"' EXIT
printf '%s\n' "${quota_state}" >"${quota_state_tmp}"
chmod 0600 "${quota_state_tmp}"
mv -f -- "${quota_state_tmp}" "${quota_state_file}"
trap - EXIT
