#!/usr/bin/env bash

set -euo pipefail

game_exit=${1:?Current Steam game exit command is required}

while :; do
  controller=$(find /dev/input/by-id -maxdepth 1 -name '*8BitDo*event-joystick' -print -quit)
  if [[ -n ${controller} ]]; then
    break
  fi
  sleep 2
done

exec evsieve \
  --input "${controller}" domain=controller grab persist=reopen \
  --copy btn:trigger_happy1@controller btn:trigger_happy1@xenia-fast-forward \
  --toggle btn:trigger_happy1@xenia-fast-forward \
  btn:trigger_happy1@xenia-double btn:trigger_happy1@xenia-reset \
  id=xenia-fast-forward \
  --hook btn:trigger_happy1@controller \
  send-key=key:leftctrl@keyboard send-key=key:f10@keyboard \
  toggle=xenia-fast-forward \
  --hook btn:trigger_happy2@controller \
  exec-shell="${game_exit}" toggle=xenia-fast-forward:1 \
  --hook btn:select@controller btn:start@controller \
  toggle=xenia-fast-forward:1 \
  --hook btn:mode@controller \
  send-key=key:leftalt@keyboard send-key=key:tab@keyboard \
  --map yield btn:trigger_happy1@xenia-double key:kpplus@keyboard \
  --map yield btn:trigger_happy1@xenia-reset key:kpasterisk@keyboard \
  --block btn:mode@controller \
  btn:trigger_happy1@controller btn:trigger_happy2@controller ff \
  --output @keyboard name="Vector Emulator Hotkeys" \
  --output @controller name="Vector 8BitDo Couch Controller" \
  create-link=/dev/input/vector-8bitdo-couch-controller
