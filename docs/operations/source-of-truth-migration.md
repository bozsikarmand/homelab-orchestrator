# Source-of-truth migration: local GitLab CE with public mirrors

Status: **planned — not started**. The public remotes (gitlab.com, GitHub)
remain the live origin until every phase below is verified.

## Target architecture

- **Source of truth:** self-hosted GitLab CE (the `gitlab-ce` catalog
  service). All human pushes and MRs happen here.
- **Mirrors (read-only):** gitlab.com and GitHub receive one-way pushes from
  the local instance. Never push to them directly — the next sync
  overwrites any divergence.

## Safety layers (why remote data cannot be lost)

1. Phases 1–2 are purely additive — the gitlab.com/GitHub repos are not
   touched until the mirrors are switched on.
2. **Pre-migration backup:** before any mirror push, mirror-clone every
   remote to local disk:

   ```bash
   mkdir -p ~/repo-backup-$(date +%F)
   for r in homelab-core homelab-orchestrator homelab-docs; do
     git clone --mirror "git@gitlab.com:homelab3964716/$r.git" "~/repo-backup-$(date +%F)/$r.git"
     git clone --mirror "git@github.com:bozsikarmand/$r.git"  "~/repo-backup-$(date +%F)/$r-gh.git"
   done
   ```

3. **Branch protection on both mirror targets** (default branch): history
   rewrites are rejected loudly instead of silently mirrored.
4. **Staged rollout:** verify the local import with a ref-by-ref diff, enable
   the mirror on the smallest repo (homelab-docs) first, verify, then the
   rest.
5. Git is content-addressed: with the pre-migration mirror backup any repo
   can be restored bit-exactly.

## Phases

1. **Deploy local GitLab CE** — `gitlab-ce` catalog service (4C/8GB/250GB).
   Web via Traefik/Cloudflare Access/Keycloak; git over SSH on port 2222
   (VPN-internal, same pattern as the service docs).
2. **Import repos** — create the group + projects locally, push from the
   existing checkouts:

   ```bash
   git remote add local git@<gitlab-vm-ip>:2222/<group>/homelab-core.git
   git push local --mirror   # per repo, from an up-to-date checkout
   ```

   Verify: same branch list, tag list, and per-branch commit counts as the
   gitlab.com remote (`git ls-remote` both sides and diff).

3. **Mirrors on** —
   - local → gitlab.com: per-project **Remote mirrors** (push mirror) in the
     local GitLab project settings; auth with a gitlab.com **deploy token**
     (write_repository) stored server-side. Wired by
     `scripts/setup-gitlabcom-mirrors.sh` (idempotent).
   - local → GitHub: `scripts/mirror-sync.sh` from cron on the runner VM
     (SSH deploy keys, write, one per GitHub repo; `/etc/homelab/mirror-repos.conf`
     maps `local-group/repo → github-org/repo`).
4. **Runner re-registration** — the local token is already provisioned:
   the deploy flow created an instance runner on the local GitLab and stored
   its token in OpenBao as `gitlab_local_runner_token`. Flip in the deploy
   config:

   ```json
   "gitlab_runner": {
     "url": "https://gitlab.<domain>",
     "token": "<the gitlab_local_runner_token from OpenBao>"
   }
   ```

   then re-run the deploy (no destroy) so VM 115 re-registers. Remove the
   `"url": "https://gitlab.com"` default and the old config token. Delete
   the stale runner entry on gitlab.com. (Instance-wide `gitlab_runner_token`
   API automation is unnecessary here — the Rails-console token is already
   in the backend.)

5. **Workflow cutover** — repoint workstation remotes to the local GitLab;
   gitlab.com/GitHub are read-only mirrors from now on.
6. **Docs** — update the remotes section of each repo's AGENTS.md/CLAUDE.md
   to describe the mirror architecture (origin = local GitLab, mirrors =
   gitlab.com/GitHub) so agents and humans don't push to the mirrors.

## Rollback

Nothing destructive happens to the mirrors until phase 3. If anything is
off before then, delete the local GitLab and stop. After phase 3, rollback
means deleting the mirrors' mirror config and pushing from the pre-migration
backup clones back to gitlab.com/GitHub.
