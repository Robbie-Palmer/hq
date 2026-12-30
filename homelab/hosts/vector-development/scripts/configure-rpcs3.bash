#!/usr/bin/env bash

set -euo pipefail

config_file=${1:?RPCS3 config path is required}
gui_settings_file=${2:?RPCS3 GUI settings path is required}
gpu_adapter=${3:?RPCS3 GPU adapter is required}

if [[ -f "${config_file}" ]]; then
  sed -i "s|^    Adapter:.*|    Adapter: ${gpu_adapter}|" "${config_file}"
  sed -i 's/^  Second Frame Limit: .*/  Second Frame Limit: 90/' "${config_file}"
  sed -i 's/^  Exit RPCS3 when process finishes: .*/  Exit RPCS3 when process finishes: true/' "${config_file}"
fi

if [[ -f "${gui_settings_file}" ]]; then
  sed -i 's/^infoBoxEnabledWelcome=.*/infoBoxEnabledWelcome=false/' "${gui_settings_file}"
fi
