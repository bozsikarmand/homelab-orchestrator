# ADR-005: Per-VM full-disk encryption (TPM-bound LUKS)

## Status

Accepted — **revised 2026-10-02: install-time encryption model** (the
original post-hoc conversion model was abandoned after five live-found
defects, see "Revision" below).

## Context

VM disks on the Proxmox host are plaintext volumes in the LVM-thin pool
(`vm/vm`). Anyone with host-root access — or possession of the physical
storage — can read every VM's filesystem offline. The 2026-09-30 security
audit recorded this as follow-up #2 (`docs/operations/security-follow-ups.md`)
with an open threat-model question.

Threat model (decided 2026-09-30): defend against **both** a host-local
attacker (stolen/compromised host) **and** host-storage/backup exposure.
Unattended operation is a hard requirement: CI runners and all other VMs must
survive reboots and power events without manual intervention, so
passphrase-at-boot full-disk encryption is excluded.

Feasibility facts gathered from the Proxmox host (PVE 9.2.11):

- `swtpm` 0.8.0 + `swtpm-tools` are installed → per-VM vTPM 2.0 is fully
  supported (`tpm_state` on the `bpg/proxmox` provider).
- There is **no hardware TPM** (`/dev/tpm*`, sysfs, `bootctl` all negative)
  and **no ZFS** — host storage is LVM-thin only, VG 99.9 % allocated.
- Therefore host-wide encryption (the doc's "ZFS encryption=on" option, or
  dm-crypt under the LVM PV) would require a manual passphrase at every host
  boot, breaking unattended host recovery after a power event. Deferred until
  a hardware TPM is present (BIOS-enableable on most boards); per-VM
  encryption is implemented now and delivers the dominant share of the
  protection.

Known limitation of vTPM-bound encryption: the vTPM state volume
(`vm-<id>-tpmstate`) lives on the same host storage as the encrypted disk, so
an attacker who steals **both** can emulate the vTPM and unlock the disk.
Per-VM FDE still closes: disk-only exfiltration (a copied volume without its
tpmstate, moved disks, disk-level backups), accidental exposure, and
decommissioned-disk leaks (tpmstate can be destroyed independently). The
residual co-located-theft gap is documented here and closes when the host
gets a hardware TPM (host layer, this ADR's deferred second half).

## Decision

Implement per-VM TPM-bound full-disk encryption as a two-module change in
`homelab-core`, opt-in per VM:

1. `proxmox-vm` gains optional `fde_enabled` (+ `fde_disk_size`,
   `tpm_state_datastore`): creates a second boot disk and a vTPM 2.0
   (`tpm_state`) alongside the existing cloud-image boot disk. The
   cloud-image disk is never modified — it stays the rollback path until the
   encrypted disk is proven.
2. New `provisioner-fde` module converts the running VM, over SSH, in four
   gated steps:
   - **convert** (in-guest): partition the second disk (ESP + unencrypted
     `/boot` + LUKS2 root), rsync the root filesystem, write crypttab/fstab,
     regenerate BLS kernel entries and the initramfs (dracut `crypt` +
     `tpm2-tss` modules), then enroll the vTPM:
     `systemd-cryptenroll --tpm2-device=auto --tpm2-pcrs=7`.
   - **flip boot order** (on the Proxmox host, via `qm set`): boot the
     encrypted disk first.
   - **verify**: after reboot, assert root is on the LUKS mapper, the
     systemd-tpm2 token is present, and — the gate that proves unattended
     unlock — the VM comes back from a **second** reboot with no console
     interaction.
   - **wipe**: only after the second verified boot, detach the plaintext
     cloud-image disk and remove its volume, so no plaintext copy of the VM
     remains on host storage.
3. A per-VM random recovery passphrase is generated at convert time and
   stored in OpenBao (`orchestrator/infra/fde/<vm-name>`) as the break-glass
   path (console passphrase entry). It never appears in logs — length/hash
   only.

Key trade-off — PCR policy: with Secure Boot disabled (OVMF, no SB keys),
a PCR-bound seal is unusable on this stack, **measured, not assumed**: OVMF
measures boot-entry state into PCR 7, so its value changes when the EFI boot
order/entries change — which is exactly what the conversion does (old value
`b926225a…` on the cloud-image boot vs `65caf8dd…` on the FDE boot), and an
unseal against a mismatched policy fails with EPERM at boot. Binding to other
PCRs is worse: 4/9 change with every kernel/initrd/GRUB update and would
brick unattended unlock on the first `dnf update`. The enrollment therefore
uses an **explicitly empty PCR list** (`--tpm2-pcrs=`), reducing the seal to
**vTPM possession** — the documented security boundary for this deployment —
and survives any boot configuration change, kernel update, and reboot.
Two implementation traps documented for the next person: (1)
`systemd-cryptenroll` **defaults to PCR 7 when `--tpm2-pcrs` is omitted**, so
the flag must be passed explicitly even when empty; (2) cryptenroll prompts
for the current passphrase on /dev/tty when not given
`--unlock-key-file=<file>` (stdin is not accepted for the key), which hangs
a remote-exec provisioner forever. Measured-boot strengthening (real PCR
binding via Secure Boot + `systemd-pcrlock`) remains future work for when the
fleet moves to UKI + SB.

`/boot` stays unencrypted (standard FDE-with-GRUB layout): GRUB must read
kernel+initramfs without a passphrase, the initramfs performs the TPM
unlock. The initramfs contains no secrets.

## Consequences

- New VMs opt in with `fde_enabled = true`; the 18 existing VMs migrate one
  at a time using the same module (attach disk + tpmstate → convert →
  verify → wipe), scheduled VM-by-VM so rollback (boot order back to the
  plaintext disk) stays available until the wipe gate passes.
- Restic **in-guest** backups are unaffected (they read the live filesystem).
  Host-level disk snapshots of encrypted volumes are ciphertext — no
  workflow change needed, but snapshot-based restores now require the same
  vTPM state to unlock.
- Destroy flows must remove the tpmstate volume together with the disks
  (Proxmox does this with the VM).
- VM disk resize on the encrypted volume happens inside the guest
  (growpart/LVM or XFS grow) — host-side `qm resize` still grows the virtual
  device, then the guest grows the filesystem as usual.
- Host-level encryption (ZFS-native or dm-crypt under the PV, unattended via
  hardware TPM) remains open and is the documented complement once a TPM is
  installed; until then the co-located-vTPM-theft caveat above applies.

## Revision 2026-10-02: install-time encryption via kickstart (supersedes the conversion model)

**Decision.** VMs are installed onto LUKS **by Anaconda**, not converted
after the fact. `proxmox-vm` gains `install_mode = "kickstart"`: the VM is
created stopped with a vTPM 2.0 attached; a host-side step attaches the
Oracle Linux boot ISO (ide2) and a per-VM OEMDRV ISO (ide3, volume label
`OEMDRV`) whose `ks.cfg` partitions the disk (ESP + `/boot` + LUKS2 PV),
installs a minimal OS with cloud-init (the existing per-service cloud-init
user-data flow is unchanged), and enrolls the vTPM in `%post`
(`systemd-cryptenroll --tpm2-device=auto --tpm2-pcrs=` — explicit empty PCR
list, same rationale as above). A new `provisioner-fde-finalize` module then
verifies (LUKS root, systemd-tpm2 token, no enrollment-failure marker,
passphrase comment scrubbed from `/root/anaconda-ks.cfg`), flips the boot
order to disk-only, **ejects and deletes the OEMDRV ISO (it carries the
passphrase)**, proves one unattended reboot, and escrows the recovery key.

The boot path from here on is the **standard RHEL LUKS path**: Anaconda
writes `rd.luks.uuid=` on the kernel cmdline and the crypttab; systemd's
cryptsetup generator in the hostonly initramfs unlocks via the TPM token.
No custom initramfs content, no dracut hooks, no unit-graph guards.

**Why the conversion model was abandoned.** It reached five verified-boot
VMs end-to-end, but every full-chain run surfaced a new last-mile defect in
the hand-assembled boot chain (bootstrap-context credentials, vault startup
timing, live-file churn during rsync, premature unmount, and finally an
intermittent `sysroot.mount` deactivation in the initramfs unit graph that
made the boot nondeterministic). Each was fixed in the module, but the
pattern was clear: we were re-deriving, by hand and at deploy time, what
Anaconda + dracut already do as their core tested path. The measured
platform facts below (OVMF boot-entry measurements into PCR 7, the
cryptenroll defaults, OVMF boot-order GC) remain valid and are honoured by
the new model.

**Costs of the revision.** Kickstart installs take ~10-20 min per VM
(longer than the ~2 min conversion) and require the per-VM OEMDRV ISO build;
the finalize step deletes it. The fleet chain runtime grows accordingly.
