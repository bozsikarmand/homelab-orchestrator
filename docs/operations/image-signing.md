# Container Image Signing

The API and Web container images are signed in GitLab CI using [Cosign](https://docs.sigstore.dev/cosign/overview/) keyless signing via GitLab OIDC.

## How it works

- On every push to `main`, the `container-api` and `container-web` jobs build and push images to the GitLab Container Registry.
- Immediately after push, Cosign signs the image digest using the GitLab CI OIDC token (`CI_JOB_JWT_V2`).
- The signature and the short-lived Fulcio certificate are stored in the Sigstore transparency log (Rekor).

## Verifying an image

You need the [Cosign](https://docs.sigstore.dev/cosign/system_config/installation/) CLI installed.

```bash
# Verify the API image
cosign verify \
  --certificate-identity-regexp "https://gitlab.com/<your-group>/<your-project>/*" \
  --certificate-oidc-issuer "https://gitlab.com" \
  $CI_REGISTRY_IMAGE/api:<tag>

# Verify the Web image
cosign verify \
  --certificate-identity-regexp "https://gitlab.com/<your-group>/<your-project>/*" \
  --certificate-oidc-issuer "https://gitlab.com" \
  $CI_REGISTRY_IMAGE/web:<tag>
```

Replace `<your-group>/<your-project>` with the actual GitLab path and `<tag>` with the image tag (e.g. `latest` or a commit SHA).

## What is verified

A successful `cosign verify` confirms that:

- The image was signed by a GitLab CI job in this project.
- The signature is backed by a Fulcio-issued certificate.
- The signature is recorded in the Rekor transparency log.

## Troubleshooting

- **Offline verification:** Keyless signing requires internet access to verify against Rekor/Fulcio. For fully offline verification you would need a Cosign key pair instead of OIDC keyless signing.
- **Runner OIDC:** The runner must expose `CI_JOB_JWT_V2`. This is available on GitLab 14.9+ and supported by the project runners.
