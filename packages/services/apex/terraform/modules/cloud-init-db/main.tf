terraform {
  required_providers {
    proxmox = {
      source  = "bpg/proxmox"
      version = ">= 0.70.0"
    }
  }
}

locals {
  # Calculate hugepages based on VM memory (approximately 20% of RAM for Oracle SGA)
  # Each hugepage is 2MB by default on Linux
  # Formula: (vm_memory_mb * 0.20) / 2 = number of 2MB hugepages
  calculated_hugepages = floor(var.vm_memory_mb * 0.20 / 2)

  # Merge calculated hugepages into kernel params
  oracle_kernel_params_with_hugepages = merge(
    var.oracle_kernel_params,
    { "vm.nr_hugepages" = tostring(local.calculated_hugepages) }
  )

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
    "tcpdump",
    "chrony",
  ]

  # Security packages
  security_packages = [
    "firewalld",
    "audit",
    "policycoreutils-python-utils",
  ]

  # EPEL packages (installed after EPEL repo is enabled)
  epel_packages = [
    "htop",
    "fail2ban",
    "fail2ban-firewalld",
  ]

  # Oracle prerequisite packages
  oracle_packages = [
    "libnsl",
    "libnsl2",
    "libaio",
    "libaio-devel",
    "bc",
    "binutils",
    "compat-openssl11",
    "elfutils-libelf",
    "elfutils-libelf-devel",
    "fontconfig-devel",
    "glibc",
    "glibc-devel",
    "ksh",
    "make",
    "sysstat",
    "libX11",
    "libXau",
    "libXi",
    "libXtst",
    "libXrender",
    "libXrender-devel",
    "libgcc",
    "libstdc++",
    "libstdc++-devel",
    "libxcb",
    "nfs-utils",
    "smartmontools",
  ]

  all_packages = concat(
    local.base_packages,
    local.security_packages,
    local.oracle_packages,
    var.extra_packages
  )

  # Generate cloud-init user-data
  user_data = yamlencode({
    hostname = var.hostname
    fqdn     = var.hostname
    timezone = var.timezone
    locale   = var.locale

    # Manage /etc/hosts - false to allow our custom write_files to handle it
    # Oracle requires hostname to resolve to real IP (not 127.0.0.1) for the listener
    manage_etc_hosts = false

    # User configuration - "default" keeps the distro's default user config
    # NOTE: Do NOT create oracle user or oinstall/dba/oper groups here!
    # The oracle-ai-database-preinstall-26ai package creates them with correct GIDs.
    # Creating them here with wrong GIDs causes Oracle configuration to fail.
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
      )]
    )

    # NOTE: Do NOT define oinstall/dba/oper groups here!
    # The oracle-ai-database-preinstall package creates them with correct GIDs (54321, 54322, etc.)
    # Creating them here with default GIDs (1000, 1001, 1002) breaks Oracle installation.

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
      # /etc/hosts - Oracle requires hostname to resolve to real IP, not 127.0.0.1
      {
        path        = "/etc/hosts"
        permissions = "0644"
        content     = <<-EOT
          # /etc/hosts for Oracle Database VM
          # Oracle listener requires hostname to resolve to real IP address
          127.0.0.1   localhost localhost.localdomain
          ::1         localhost localhost.localdomain

          # VM hostname must resolve to real private IP for Oracle listener
          ${var.vm_ip}   ${var.hostname}
        EOT
      },
      # SSH hardening
      {
        path        = "/etc/ssh/sshd_config.d/99-hardening.conf"
        permissions = "0600"
        content     = <<-EOT
          # SSH Hardening - Database VM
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
      # Oracle kernel parameters (with dynamically calculated hugepages)
      {
        path        = "/etc/sysctl.d/99-oracle.conf"
        permissions = "0644"
        content = join("\n", concat(
          ["# Oracle Database kernel parameters"],
          ["# Hugepages calculated based on ${var.vm_memory_mb}MB VM memory (20% for SGA)"],
          [for k, v in local.oracle_kernel_params_with_hugepages : "${k} = ${v}"]
        ))
      },
      # Oracle resource limits
      {
        path        = "/etc/security/limits.d/99-oracle.conf"
        permissions = "0644"
        content = join("\n", concat(
          ["# Oracle Database resource limits"],
          [for limit in var.oracle_limits : "${limit.domain} ${limit.type} ${limit.item} ${limit.value}"]
        ))
      },
      # Oracle environment
      {
        path        = "/etc/profile.d/oracle.sh"
        permissions = "0644"
        content     = <<-EOT
          # Oracle environment variables
          export ORACLE_BASE=/opt/oracle
          export ORACLE_HOME=${var.oracle_home}
          export ORACLE_SID=${var.oracle_sid}
          export PATH=$ORACLE_HOME/bin:$PATH
          export LD_LIBRARY_PATH=$ORACLE_HOME/lib:$${LD_LIBRARY_PATH:-}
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
          ignoreip = 127.0.0.1/8 ${var.gateway_ip} ${var.admin_ssh_source_ip != null ? var.admin_ssh_source_ip : ""}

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

      # Firewall - STRICT: Only Oracle port from Web VM, SSH only from admin/bastion
      "firewall-cmd --permanent --zone=public --set-target=DROP",
      # Security: Remove default SSH service and add restricted SSH access
      "firewall-cmd --permanent --remove-service=ssh || true",
      # SSH access: from admin/bastion if specified, otherwise from private network
      "firewall-cmd --permanent --add-rich-rule='rule family=ipv4 source address=${var.admin_ssh_source_ip != null ? var.admin_ssh_source_ip : "10.0.0.0/8"} port port=22 protocol=tcp accept'",
      # SSH access from gateway (bastion traffic arrives via gateway when routing between subnets)
      "firewall-cmd --permanent --add-rich-rule='rule family=ipv4 source address=${var.gateway_ip} port port=22 protocol=tcp accept'",
      "firewall-cmd --permanent --add-rich-rule='rule family=ipv4 source address=${var.web_vm_ip} port port=1521 protocol=tcp accept'",
      # Allow localhost connections for loadjava and local sqlplus
      "firewall-cmd --permanent --add-rich-rule='rule family=ipv4 source address=127.0.0.1 port port=1521 protocol=tcp accept'",
      "firewall-cmd --permanent --add-rich-rule='rule family=ipv4 source address=${var.vm_ip} port port=1521 protocol=tcp accept'",
      # 1521 from gateway: SSH-tunneled connections from the bastion arrive
      # with the gateway IP as their source (Proxmox routes between subnets
      # via vmbr1). Required for dev tools like SQL Developer / DBeaver.
      "firewall-cmd --permanent --add-rich-rule='rule family=ipv4 source address=${var.gateway_ip} port port=1521 protocol=tcp accept'",
      "firewall-cmd --reload",

      # SELinux enforcing
      "setenforce 1",
      "sed -i 's/^SELINUX=.*/SELINUX=enforcing/' /etc/selinux/config",

      # Oracle directories
      "mkdir -p /opt/oracle",
      "mkdir -p /opt/oracle/oradata",
      "mkdir -p /opt/oracle/oraInventory",
      "chown -R ${var.oracle_user}:oinstall /opt/oracle",
      "chmod -R 775 /opt/oracle",

      # Apply kernel parameters
      "sysctl -p /etc/sysctl.d/99-oracle.conf",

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

    final_message = "Database VM cloud-init completed after $UPTIME seconds"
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
