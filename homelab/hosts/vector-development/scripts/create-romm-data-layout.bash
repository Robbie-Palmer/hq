install -d -m 0750 -o root -g root "${VECTOR_ROMM_DATA_PATH}"
for directory in assets config database redis resources; do
  install -d -m 0750 -o root -g root "${VECTOR_ROMM_DATA_PATH}/${directory}"
done
