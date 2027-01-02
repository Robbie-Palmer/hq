#!/usr/bin/env bash
set -euo pipefail

ansible-inventory --list >/dev/null
for playbook in playbooks/*.yml; do
  ansible-playbook --syntax-check "$playbook"
done
