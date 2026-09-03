# Redis Cluster service wrapper — consumed by the orchestrator DeployEngine.

variable "vm_id" {
  description = "VM ID for the Redis Cluster node"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for the Redis Cluster VM (CIDR format)"
  type        = string
  default     = ""
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = ""
}

variable "node_name" {
  description = "Redis cluster node name"
  type        = string
  default     = "redis-1"
}

variable "node_index" {
  description = "Zero-based index of this node"
  type        = number
  default     = 0
}

variable "cluster_nodes" {
  description = "List of Redis cluster node IPs"
  type        = list(string)
  default     = []
}

variable "redis_password" {
  description = "Redis cluster password"
  type        = string
  sensitive   = true
  default     = ""
}

variable "master_port" {
  description = "Redis master port"
  type        = number
  default     = 6379
}

variable "replica_port" {
  description = "Redis replica port"
  type        = number
  default     = 6380
}

variable "software_version" {
  description = "Redis version tag"
  type        = string
  default     = "7"
}

module "cloud_init_redis_cluster" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-redis-cluster"

  hostname            = var.node_name
  domain              = var.domain
  ssh_authorized_keys = var.ssh_public_keys
}

module "redis_cluster_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name               = var.node_name
  vm_id                 = var.vm_id
  target_node           = var.proxmox_node
  storage_pool          = var.storage_pool
  ip_address            = var.ip_address
  gateway               = var.gateway
  cloud_init_ssh_keys   = var.ssh_public_keys
  cloud_init_user_data  = module.cloud_init_redis_cluster.user_data
  cpu_cores             = 1
  memory_mb             = 2048
  disk_size             = "40G"
  cloud_image_datastore = var.cloud_image_datastore
  cloud_init_datastore  = var.cloud_init_datastore
  ssh_private_key_path  = var.ssh_private_key_path
  ssh_jump_host         = var.ssh_jump_host
  ssh_bastion_user      = var.ssh_bastion_user
  ssh_bastion_key_path  = var.ssh_bastion_key_path
  network_bridge        = var.network_bridge
  tags                  = ["homelab", "base-infra", "redis-cluster", "terraform"]
}

module "provisioner_redis_cluster" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-redis-cluster"
  depends_on = [module.redis_cluster_vm]

  ssh_host                 = module.redis_cluster_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path

  node_name      = var.node_name
  node_index     = var.node_index
  cluster_nodes  = length(var.cluster_nodes) > 0 ? var.cluster_nodes : [module.redis_cluster_vm.ip_address]
  redis_password = var.redis_password
  master_port    = var.master_port
  replica_port   = var.replica_port
}

output "vm_ip" {
  value = module.redis_cluster_vm.ip_address
}

output "master_endpoint" {
  value = "${module.redis_cluster_vm.ip_address}:${var.master_port}"
}

output "replica_endpoint" {
  value = "${module.redis_cluster_vm.ip_address}:${var.replica_port}"
}
