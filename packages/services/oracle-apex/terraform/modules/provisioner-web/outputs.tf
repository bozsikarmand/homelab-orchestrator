output "ords_url" {
  description = "ORDS URL"
  value       = "http://${var.ssh_host}:${var.tomcat_port}/ords/"
}

output "apex_url" {
  description = "APEX URL"
  value       = "http://${var.ssh_host}:${var.tomcat_port}/ords/apex"
}

output "tomcat_version" {
  description = "Installed Tomcat version"
  value       = var.tomcat_version
}

output "ords_version" {
  description = "Installed ORDS version"
  value       = var.ords_version
}
