quota_state="${VECTOR_ATTIC_PROJECT_QUOTA_LAYOUT_VERSION}:$(findmnt --noheadings --output UUID / | tr -d ' ')"
quota_state_file=/var/lib/vector-development/attic-project-quota-layout
if [[ "$(cat "${quota_state_file}" 2>/dev/null || true)" != "${quota_state}" ]]; then
  find "${VECTOR_ATTIC_DATA_PATH}" -xdev ! -type l -exec chattr -p "${VECTOR_ATTIC_PROJECT_ID}" {} +
fi

find "${VECTOR_ATTIC_DATA_PATH}" -xdev -type d -exec chattr +P {} +
setquota --project "${VECTOR_ATTIC_PROJECT_ID}" 0 "${VECTOR_ATTIC_BLOCK_HARD_LIMIT}" 0 "${VECTOR_ATTIC_INODE_HARD_LIMIT}" /

repquota --project --verbose --no-names --output=csv / \
  | awk -F, \
    -v attic_id="#${VECTOR_ATTIC_PROJECT_ID}" \
    -v attic_blocks="${VECTOR_ATTIC_BLOCK_HARD_LIMIT_KIB}" \
    -v attic_inodes="${VECTOR_ATTIC_INODE_HARD_LIMIT}" '
      $1 == attic_id {
        attic_found = 1
        if ($6 != attic_blocks || $10 != attic_inodes) exit 1
      }
      END { if (!attic_found) exit 1 }
    '

quota_state_tmp="$(mktemp "${quota_state_file}.XXXXXX")"
trap 'rm -f -- "${quota_state_tmp}"' EXIT
printf '%s\n' "${quota_state}" >"${quota_state_tmp}"
chmod 0600 "${quota_state_tmp}"
mv -f -- "${quota_state_tmp}" "${quota_state_file}"
trap - EXIT
