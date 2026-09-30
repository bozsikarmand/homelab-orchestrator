# Container Image Signing

The API and Web container images are signed in GitLab CI using [Cosign](https://docs.sigstore.dev/cosign/overview/) with a **static key pair**.

## Why not keyless?

Keyless signing needs Fulcio to trust the GitLab OIDC issuer. Public Fulcio (sigstore.dev) allowlists a fixed set of issuers (gitlab.com, github.com, Google, …) and does **not** accept self-hosted GitLab instances — the first live signing attempt on this instance failed with `POST https://fulcio.sigstore.dev/api/v1/signingCert returned 400 … "There was an error processing the identity token"` (2026-09-30). Keyless on a self-managed GitLab requires self-hosting Fulcio + Rekor; that is tracked as a security follow-up. Until then: static ECDSA key pair.

## How it works

- On every push to `main`, the `container-api` and `container-web` jobs (build runner, see `security-follow-ups.md` #1) build and push images to the GitLab Container Registry over the LAN-internal address (`HL_INTERNAL_REGISTRY`).
- Immediately after push, cosign signs the image with the static private key:
  - `COSIGN_PRIVATE_KEY` — protected **file** CI variable (only available on protected refs, i.e. `main`).
  - `COSIGN_PASSWORD` — protected, masked CI variable; cosign reads it automatically to decrypt the key.
  - The public half is committed at `security/cosign.pub` (safe to publish — verification only).
- `container-api` also attaches the SLSA provenance attestation (`cosign attest --type slsaprovenance`); `verify-provenance` proves the attestation is consumable before the deploy trusts it.

## Verifying an image

```bash
cosign verify --key security/cosign.pub $HL_INTERNAL_REGISTRY/homelab/homelab-orchestrator/api:<tag>
cosign verify-attestation --type slsaprovenance --key security/cosign.pub $HL_INTERNAL_REGISTRY/homelab/homelab-orchestrator/api:<tag>
```

or use `scripts/verify-image-provenance.sh <image>` (downloads the pinned cosign, logs in with `REGISTRY_USER/PASSWORD` when set).

A successful verify confirms the image (and its SLSA predicate) was signed by whoever holds the private key — i.e. a `main`-branch CI job on this GitLab. Verification needs no internet (no Fulcio/Rekor round-trips).

## Key rotation

1. `cosign generate-key-pair` (set `COSIGN_PASSWORD` to a fresh random value).
2. Replace the `COSIGN_PRIVATE_KEY` / `COSIGN_PASSWORD` CI variables (protected).
3. Commit the new `security/cosign.pub`.
4. Old signatures stay verifiable with the old public key — keep it around (e.g. `security/cosign-<yyyy>.pub.pubkey`) until no deployed image references it.

## Troubleshooting

- **`x509: cannot validate certificate for 192.168.100.116`**: old symptom from the keyless era — the registry cert now carries the IP SAN; make sure clients trust the step-ca root (`REGISTRY_CA_CRT` CI file variable, appended to the CA bundle in the jobs).
