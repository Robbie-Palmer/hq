# The Registrar purchase already created this zone. Keep the registration
# and billing outside Terraform, and adopt the existing zone in place.
import {
  to = cloudflare_zone.thelongsum
  id = "2d194057d41d53817fe5cea848d7e12b"
}

resource "cloudflare_zone" "thelongsum" {
  account_id = var.cloudflare_account_id
  zone       = "thelongsum.com"

  lifecycle {
    prevent_destroy = true
  }
}

# Only the production finance proxy needs Worker access and telemetry bindings.
resource "cloudflare_pages_project" "thelongsum" {
  account_id        = var.cloudflare_account_id
  name              = "thelongsum"
  production_branch = var.production_branch

  deployment_configs {
    production {
      environment_variables = {
        DEPLOYMENT_ENV           = "production"
        PERSONAL_FINANCE_API_URL = var.personal_finance_api_url
        POSTHOG_KEY              = var.posthog_key
        POSTHOG_OTLP_BASE_URL    = var.posthog_otlp_base_url
      }
      secrets = {
        for key, value in local.finance_access.production : key => value if trimspace(value) != ""
      }
      compatibility_date  = "2026-12-22"
      usage_model         = "standard"
      compatibility_flags = ["nodejs_compat"]
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "cloudflare_record" "thelongsum" {
  for_each = toset(["@", "www"])

  zone_id = cloudflare_zone.thelongsum.id
  name    = each.key
  type    = "CNAME"
  content = cloudflare_pages_project.thelongsum.subdomain
  ttl     = 1
  proxied = true
}

resource "cloudflare_pages_domain" "thelongsum" {
  for_each = cloudflare_record.thelongsum

  account_id   = var.cloudflare_account_id
  project_name = cloudflare_pages_project.thelongsum.name
  domain       = each.value.hostname
}

# Browser storage belongs to one origin. Keep www deep links on the same
# household as visits to the apex, including the selected account or tab.
resource "cloudflare_ruleset" "thelongsum" {
  zone_id = cloudflare_zone.thelongsum.id
  name    = "The Long Sum redirects"
  kind    = "zone"
  phase   = "http_request_dynamic_redirect"

  rules {
    ref         = "finance_www_to_apex"
    description = "Use one origin for browser storage"
    expression  = "(http.host eq \"www.${cloudflare_zone.thelongsum.zone}\")"
    action      = "redirect"

    action_parameters {
      from_value {
        status_code           = 301
        preserve_query_string = true
        target_url {
          expression = "concat(\"https://${cloudflare_zone.thelongsum.zone}\", http.request.uri.path)"
        }
      }
    }
  }
}
