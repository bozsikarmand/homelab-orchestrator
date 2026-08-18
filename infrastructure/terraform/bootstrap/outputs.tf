output "bootstrap_vm_ip" {
  description = "IP address of the bootstrap VM"
  value       = split("/", var.bootstrap_ip)[0]
}

output "bootstrap_ssh_command" {
  description = "SSH command to connect to the bootstrap VM"
  value       = "ssh -i ${var.ssh_private_key_path} deploy@${split("/", var.bootstrap_ip)[0]}"
}
