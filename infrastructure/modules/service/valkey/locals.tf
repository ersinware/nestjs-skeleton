locals {
  name_prefix       = "${var.project}-${var.environment}"
  subnet_group_name = "${local.name_prefix}-valkey-subnet-group"

  stores = {
    for key, store in var.stores : key => merge(store, {
      replication_group_id = "${local.name_prefix}-${store.id_suffix}"
      parameter_group_name = "${local.name_prefix}-valkey-${store.id_suffix}-pg"
    })
  }
}
