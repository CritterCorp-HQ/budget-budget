#!/bin/sh
# Sets up the GitHub repository of an app from the template (docs/template.md): the label scheme
# of docs/development.md#workflow and, with --self-hosted, CI on self-hosted runners.
# Run inside the clone after `gh auth login`; safe to run again (labels are updated in place).
#
#   scripts/github-setup.sh [--self-hosted] [topic:name=Description …]
#
# Extra arguments add the app's own topic labels, e.g. "topic:plants=Plants, species, care".
set -eu

self_hosted=false
if [ "${1:-}" = "--self-hosted" ]; then self_hosted=true; shift; fi

label() { # label <name> <color> <description>
  gh label create "$1" --color "$2" --description "$3" --force > /dev/null
  echo "✓ $1"
}

# GitHub's defaults that the scheme replaces.
for old in bug documentation enhancement wontfix; do
  gh label delete "$old" --yes > /dev/null 2>&1 || true
done

label "type: feature" 1d76db "New functionality"
label "type: bug" d73a4a "Something doesn't work as intended"
label "type: documentation" 0075ca "Documentation only"
label "type: security" b60205 "Vulnerability or hardening"
label "type: chore" c5def5 "Maintenance, refactoring, CI, dependencies"
label "priority: high" e11d21 "Do next"
label "priority: medium" fef2c0 "Should be done soon"
label "priority: low" c2e0c6 "Nice to have, whenever there is time"
label "status: refined" bfdadc "Feature has been refined (decisions and consequences thought through)"
label "bug: wont fix" ffffff "Bug that will not be fixed"
label "bug: cannot reproduce" e4e669 "Bug could not be reproduced"
label "bug: information needed" fbca04 "Waiting for more details from the reporter"
label "skip-changelog" ededed "Leave out of the release notes"
label "accessibility" f143ab "Barrier affecting people with disabilities"
label "topic: auth" 5319e7 "Login, users, roles, 2FA"
label "topic: workspaces" 5319e7 "Workspaces, members, invitations"
label "topic: ui" 5319e7 "Web UI, UX, accessibility, offline/PWA"
label "topic: ops" 5319e7 "Deployment, updates, releases, monitoring"
label "topic: integrations" 5319e7 "External systems"

for spec in "$@"; do
  name="${spec%%=*}"
  description="${spec#*=}"
  label "topic: ${name#topic:}" 5319e7 "$description"
done

if [ "$self_hosted" = true ]; then
  # Only switch once a runner can take the jobs: without one they wait in the queue forever.
  repo="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
  online="$(gh api "repos/$repo/actions/runners" --jq '[.runners[] | select(.status == "online")] | length')"
  if [ "$(gh api "repos/$repo" --jq .owner.type)" = Organization ]; then
    org="${repo%%/*}"
    online=$((online + $(gh api "orgs/$org/actions/runners" --jq '[.runners[] | select(.status == "online")] | length')))
  fi
  if [ "$online" -gt 0 ]; then
    gh variable set RUNS_ON --body '["self-hosted","Linux","X64"]'
    echo "✓ CI runs on self-hosted runners (RUNS_ON)"
  else
    token="$(gh api -X POST "repos/$repo/actions/runners/registration-token" --jq .token)"
    echo "✗ No self-hosted runner is online for $repo, so CI stays on GitHub-hosted runners."
    echo "  Register one on the runner host (token valid for one hour), then run this script again:"
    echo "    ./config.sh --url https://github.com/$repo --token $token --labels self-hosted,Linux,X64"
    echo "    sudo ./svc.sh install && sudo ./svc.sh start"
  fi
fi
