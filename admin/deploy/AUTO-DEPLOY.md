# Auto-deploy on merge

After this is set up, every merge into `main` runs the tests on GitHub and,
if they pass, deploys to the VPS: `git pull`, `npm ci` (only when
dependencies changed), `npm run migrate` (only when `admin/sql/` changed),
`pm2 restart tripreviewall-admin`, `npm run regenerate-all`.

Files: `.github/workflows/deploy.yml` (GitHub side), `admin/deploy/deploy.sh`
(server side). The deploy key can only run `deploy.sh`: it is pinned with a
forced command in `authorized_keys`, so a leaked key cannot open a shell.

## One-time setup

On the VPS, logged in as `deploy`:

```
cd ~/tripreviewall
git pull
ssh-keygen -t ed25519 -N "" -f ~/.ssh/github_deploy -C github-deploy
echo "command=\"bash /home/deploy/tripreviewall/admin/deploy/deploy.sh\",no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty $(cat ~/.ssh/github_deploy.pub)" >> ~/.ssh/authorized_keys
curl -4 -s ifconfig.me
```

The last line prints the VPS IP address. Then:

```
ssh-keyscan -t ed25519 <VPS IP>
cat ~/.ssh/github_deploy
```

In GitHub: repository → Settings → Secrets and variables → Actions →
New repository secret, three times:

| Name | Value |
|---|---|
| `DEPLOY_HOST` | the VPS IP |
| `DEPLOY_KNOWN_HOSTS` | the whole line printed by `ssh-keyscan` |
| `DEPLOY_SSH_KEY` | the whole private key printed by `cat`, including the BEGIN and END lines |

Test: repository → Actions → Deploy → Run workflow. Both jobs should turn
green, and the deploy log ends with `Deploy finished` or `Already up to date`.

`git fetch` on the VPS must work without a password prompt (as it does when
`git pull` runs without asking). If the deploy log shows an authentication
error, add a read-only deploy key for the repository on the VPS first.

## Turning it off

Delete the `command="…deploy.sh"` line from `~/.ssh/authorized_keys` on the
VPS, or disable the workflow under Actions → Deploy → `…` → Disable workflow.
