resource "neon_project" "inbox_signal_production" {
  name                      = "inbox-signal-production"
  org_id                    = var.neon_org_id
  pg_version                = var.neon_pg_version
  region_id                 = var.neon_region
  history_retention_seconds = 21600

  branch {
    name          = "production"
    database_name = "inbox_signal_production"
    role_name     = "inbox_signal_owner"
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

resource "cloudflare_r2_bucket" "inbox_signal_production" {
  account_id = var.cloudflare_account_id
  name       = "inbox-signal-production"
  location   = "ENAM"

  lifecycle {
    prevent_destroy = true
  }
}

import {
  to = neon_project.inbox_signal_production
  id = var.project_ids.production
}

import {
  to = cloudflare_r2_bucket.inbox_signal_production
  id = "${var.cloudflare_account_id}/inbox-signal-production"
}
