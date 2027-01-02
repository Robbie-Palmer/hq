# The existing project and parent environments are adopted in delivery.tf.
# Do not mirror these configs to GitHub or put secret material into state.
resource "doppler_config" "inbox_signal" {
  for_each = {
    ops_inbox_signal_production = "ops"
    ops_inbox_signal_deploy     = "ops"
  }
  project     = local.declared_delivery_registry["personal-site"].doppler.project.name
  environment = each.value
  name        = each.key

  lifecycle {
    prevent_destroy = true
  }
}

# The provider tries to configure paid inheritance during creation on this
# workplace. Adopt the two standalone configs without enabling inheritance.
import {
  for_each = var.enable_existing_imports ? toset(["ops_inbox_signal_production", "ops_inbox_signal_deploy"]) : toset([])
  to       = doppler_config.inbox_signal[each.key]
  id       = "personal-site.ops.${each.key}"
}
