output "oracle_sid" {
  description = "Oracle SID"
  value       = var.oracle_sid
}

output "oracle_pdb" {
  description = "Oracle PDB name"
  value       = var.oracle_pdb
}

output "connection_string" {
  description = "Database connection string"
  value       = "${var.ssh_host}:1521/${var.oracle_pdb}"
}

output "apex_version" {
  description = "Installed APEX version"
  value       = var.apex_version
}
