terraform {
  required_providers {
    proxmox = {
      source  = "bpg/proxmox"
      version = ">= 0.70.0"
    }
  }
}

locals {
  # Base packages
  base_packages = [
    "qemu-guest-agent",
    "vim-enhanced",
    "curl",
    "wget",
    "tar",
    "gzip",
    "unzip",
    "git",
    "jq",
    "tmux",
    "rsync",
    "lsof",
    "net-tools",
    "bind-utils",
    "chrony",
  ]

  # Security packages
  security_packages = [
    "firewalld",
    "audit",
    "policycoreutils-python-utils",
  ]

  # Java packages for ORDS/Tomcat
  java_packages = [
    "java-21-openjdk",
    "java-21-openjdk-devel",
  ]

  all_packages = concat(
    local.base_packages,
    local.security_packages,
    local.java_packages,
    var.extra_packages
  )

  # Generate cloud-init user-data
  user_data = yamlencode({
    hostname = var.hostname
    fqdn     = var.hostname
    timezone = var.timezone
    locale   = var.locale

    # Manage /etc/hosts
    manage_etc_hosts = true

    # User configuration - "default" keeps the distro's default user config
    users = concat(
      ["default"],
      [merge(
        {
          name                = var.username
          groups              = "wheel,adm,systemd-journal"
          sudo                = "ALL=(ALL) NOPASSWD:ALL"
          shell               = "/bin/bash"
          lock_passwd         = var.password_hash == null  # false if password is set
          ssh_authorized_keys = var.ssh_authorized_keys
        },
        var.password_hash != null ? { passwd = var.password_hash } : {}
      )],
      [
        # Tomcat user
        {
          name        = "tomcat"
          system      = true
          shell       = "/bin/false"
          homedir     = "/opt/tomcat"
          lock_passwd = true
        },
        # ORDS user
        {
          name        = "ords"
          system      = true
          shell       = "/bin/bash"
          homedir     = "/home/ords"
          lock_passwd = true
        }
      ]
    )

    # Package management
    package_update  = true
    package_upgrade = true
    packages        = local.all_packages

    # NTP configuration
    ntp = {
      enabled = true
      servers = var.ntp_servers
    }

    # SSH - key only
    ssh_pwauth = false

    # Write files
    write_files = [
      # SSH hardening
      {
        path        = "/etc/ssh/sshd_config.d/99-hardening.conf"
        permissions = "0600"
        content     = <<-EOT
          # SSH Hardening - Web VM
          PermitRootLogin no
          PasswordAuthentication no
          PubkeyAuthentication yes
          MaxAuthTries 10
          ClientAliveInterval 300
          ClientAliveCountMax 2
          X11Forwarding no
          AllowTcpForwarding no
          AllowAgentForwarding no
          PermitEmptyPasswords no
        EOT
      },
      # fail2ban configuration
      # Note: <multiport> must be escaped in YAML to prevent interpretation as tags
      {
        path        = "/etc/fail2ban/jail.local"
        permissions = "0644"
        content     = <<-EOT
          [DEFAULT]
          bantime = 1h
          findtime = 10m
          maxretry = 5
          banaction = firewallcmd-rich-rules[actiontype="<multiport>"]
          ignoreip = 127.0.0.1/8 ${var.gateway_ip}

          [sshd]
          enabled = true
          port = 22
          filter = sshd
          logpath = /var/log/secure
          maxretry = 10
          bantime = 3600
        EOT
      },
    ]

    # Run commands
    runcmd = [
      # Install EPEL based on OS type
      var.os_type == "oracle" ? "dnf install -y oracle-epel-release-el9" : "dnf install -y epel-release",
      "dnf install -y htop fail2ban fail2ban-firewalld",

      # Enable services
      "systemctl daemon-reload",
      "systemctl enable --now qemu-guest-agent",
      "systemctl enable --now chronyd",
      "systemctl enable --now firewalld",
      "systemctl enable --now auditd",
      "systemctl enable --now fail2ban",

      # Add DB host to /etc/hosts
      "echo '${var.db_vm_ip} apex-db oracle-db' >> /etc/hosts",

      # Firewall - STRICT: Only Tomcat port from Proxy VM
      "firewall-cmd --permanent --zone=public --set-target=DROP",
      "firewall-cmd --permanent --add-service=ssh",
      "firewall-cmd --permanent --add-rich-rule='rule family=ipv4 source address=${var.proxy_vm_ip} port port=8080 protocol=tcp accept'",
      "if [ -n '${var.gateway_ip}' ]; then firewall-cmd --permanent --add-rich-rule='rule family=ipv4 source address=${var.gateway_ip} port port=8080 protocol=tcp accept'; fi",
      "firewall-cmd --reload",

      # SELinux enforcing
      "setenforce 1",
      "sed -i 's/^SELINUX=.*/SELINUX=enforcing/' /etc/selinux/config",

      # Create directories for Tomcat and ORDS
      "mkdir -p /opt/tomcat",
      "mkdir -p /etc/ords",
      "mkdir -p /opt/oracle/apex",

      # Restart SSHD
      "systemctl restart sshd",

      # OpenBao Agent readiness: create user/directories and pre-install the
      # agent binary. The orchestrator deploy engine will supply AppRole
      # credentials and agent templates post-deploy via SSH.
      "id openbao-agent &>/dev/null || useradd --system --home-dir /etc/openbao-agent --shell /usr/sbin/nologin openbao-agent",
      "mkdir -p /etc/openbao-agent/templates /var/lib/openbao-agent/rendered",
      "chown -R openbao-agent:openbao-agent /etc/openbao-agent /var/lib/openbao-agent",
      "chmod 750 /etc/openbao-agent /var/lib/openbao-agent",
      "curl -fSL https://github.com/openbao/openbao/releases/download/v${var.openbao_agent_version}/bao_${var.openbao_agent_version}_Linux_x86_64.tar.gz | tar xz -C /usr/local/bin bao && chmod 755 /usr/local/bin/bao",
    ]

    final_message = "Web VM cloud-init completed after $UPTIME seconds"
  })
}

output "user_data" {
  description = "Cloud-init user-data configuration"
  value       = "#cloud-config\n${local.user_data}"
}

output "user_data_base64" {
  description = "Cloud-init user-data configuration (base64 encoded)"
  value       = base64encode("#cloud-config\n${local.user_data}")
}
