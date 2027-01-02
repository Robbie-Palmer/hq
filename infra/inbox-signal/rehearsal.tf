# Synthetic fixtures only. Keep the root branch empty. Each rehearsal creates
# disposable children and exercises point-in-time restore within this project.
resource "neon_project" "inbox_signal_rehearsal" {
  name                      = "inbox-signal-rehearsal"
  org_id                    = var.neon_org_id
  pg_version                = var.neon_pg_version
  region_id                 = var.neon_region
  history_retention_seconds = 21600

  branch {
    name          = "synthetic-base"
    database_name = "inbox_signal_rehearsal"
    role_name     = "rehearsal_owner"
  }

  quota {
    compute_time_seconds = 360000
    data_transfer_bytes  = 5368709120
    logical_size_bytes   = 536870912
  }

  lifecycle {
    prevent_destroy = true
  }
}

# No public domain or Worker binding. The synthetic purge needs immediate
# deletion, so this bucket must remain separate from a locked private archive.
resource "cloudflare_r2_bucket" "inbox_signal_rehearsal" {
  account_id = var.cloudflare_account_id
  name       = "inbox-signal-rehearsal"
  location   = "ENAM"

  lifecycle {
    prevent_destroy = true
  }
}

import {
  to = neon_project.inbox_signal_rehearsal
  id = var.project_ids.rehearsal
}

import {
  to = cloudflare_r2_bucket.inbox_signal_rehearsal
  id = "${var.cloudflare_account_id}/inbox-signal-rehearsal"
}
