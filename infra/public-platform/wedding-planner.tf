# Enable each environment only when its Worker is ready.
variable "wedding_planner_production_proxy" {
  description = "Wedding Planner HTTPS origin and dedicated production Access service token"
  type        = object({ origin = string, client_id = string, client_secret = string })
  default     = null
  sensitive   = true

  validation {
    condition = var.wedding_planner_production_proxy == null ? true : (
      var.wedding_planner_production_proxy.origin == "https://wedding-planner-api.robbiepalmer95.workers.dev" &&
      trimspace(var.wedding_planner_production_proxy.client_id) != "" &&
      trimspace(var.wedding_planner_production_proxy.client_secret) != ""
    )
    error_message = "Use the protected production Wedding Planner Worker origin and both Access credentials."
  }
}

variable "wedding_planner_preview_proxy" {
  description = "Wedding Planner PR Worker origin template and dedicated preview Access service token"
  type        = object({ origin = string, client_id = string, client_secret = string })
  default     = null
  sensitive   = true

  validation {
    condition = var.wedding_planner_preview_proxy == null ? true : (
      can(regex("^https://[A-Za-z0-9.-]*\\{pr\\}[A-Za-z0-9.-]+$", var.wedding_planner_preview_proxy.origin)) &&
      trimspace(var.wedding_planner_preview_proxy.client_id) != "" &&
      trimspace(var.wedding_planner_preview_proxy.client_secret) != ""
    )
    error_message = "Provide a preview origin containing one {pr} placeholder and both preview Wedding Planner Access credentials."
  }
}

locals {
  wedding_proxies = {
    production = var.wedding_planner_production_proxy
    preview    = var.wedding_planner_preview_proxy
  }
  wedding_secrets = {
    for environment, proxy in local.wedding_proxies : environment => proxy == null ? {} : {
      WEDDING_ACCESS_CLIENT_ID     = proxy.client_id
      WEDDING_ACCESS_CLIENT_SECRET = proxy.client_secret
    }
  }
  wedding_production_env = var.wedding_planner_production_proxy == null ? {} : {
    WEDDING_PLANNER_API_URL = var.wedding_planner_production_proxy.origin
  }
  wedding_preview_env = var.wedding_planner_preview_proxy == null ? {} : {
    WEDDING_PLANNER_API_PREVIEW_ORIGIN_TEMPLATE = var.wedding_planner_preview_proxy.origin
  }
  proxy_ids = compact(concat(
    [for proxy in local.wedding_proxies : proxy.client_id if proxy != null],
    [for pair in values(local.finance_access) : pair.CF_ACCESS_CLIENT_ID]
  ))
  proxy_secrets = compact(concat(
    [for proxy in local.wedding_proxies : proxy.client_secret if proxy != null],
    [for pair in values(local.finance_access) : pair.CF_ACCESS_CLIENT_SECRET]
  ))
}
