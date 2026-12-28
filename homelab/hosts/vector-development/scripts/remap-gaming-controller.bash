#!/usr/bin/env bash

set -euo pipefail

game_exit=${1:?Current Steam game exit command is required}
xenia_mode_marker=${2:-/run/user/1001/vector-xenia-fast-forward}

while :; do
  controller=$(find /dev/input/by-id -maxdepth 1 -name '*8BitDo*event-joystick' -print -quit)
  if [[ -n ${controller} ]]; then
    break
  fi
  sleep 2
done

evsieve_arguments=(
  --input "${controller}" domain=controller grab persist=reopen
)

xenia_mode_active=false
if [[ -e ${xenia_mode_marker} ]]; then
  if flock -n "${xenia_mode_marker}" -c true; then
    rm -f -- "${xenia_mode_marker}"
  else
    xenia_mode_active=true
  fi
fi

if [[ ${xenia_mode_active} == true ]]; then
  evsieve_arguments+=(
    --copy btn:trigger_happy1@controller btn:trigger_happy1@xenia-fast-forward
    --toggle btn:trigger_happy1@xenia-fast-forward
    btn:trigger_happy1@xenia-double btn:trigger_happy1@xenia-reset
    id=xenia-fast-forward
    --hook btn:trigger_happy1@controller toggle=xenia-fast-forward
    --hook btn:trigger_happy2@controller
    exec-shell="${game_exit}" toggle=xenia-fast-forward:1
    --map yield btn:trigger_happy1@xenia-double key:kpplus@keyboard
    --map yield btn:trigger_happy1@xenia-reset key:kpasterisk@keyboard
  )
else
  evsieve_arguments+=(
    --hook btn:trigger_happy1@controller
    send-key=key:f10@keyboard send-key=key:grave@keyboard
    --hook btn:trigger_happy2@controller exec-shell="${game_exit}"
  )
fi

exec evsieve \
  "${evsieve_arguments[@]}" \
  --hook btn:mode@controller \
  send-key=key:leftalt@keyboard send-key=key:tab@keyboard \
  --block btn:mode@controller \
  btn:trigger_happy1@controller btn:trigger_happy2@controller ff \
  --output @keyboard name="Vector Emulator Hotkeys" \
  --output @controller name="Vector 8BitDo Couch Controller" \
  create-link=/dev/input/vector-8bitdo-couch-controller
