# FitApp Production Environment

This directory contains the production environment setup for FitApp. The production environment pulls code from GitHub `main` branch and builds Docker images for deployment.

## ⚠️ Important Notes

- **Production uses `main` branch** - Only deploy tested, stable code
- **No hot reload** - Code is baked into Docker images
- **Separate from development** - Uses different ports, volumes, and network
- **Requires rebuild** - Must rebuild images to update code

## Quick Start

### Prerequisites

- Docker and Docker Compose installed
- GitHub repository accessible
- Environment variables configured
- `main` branch up to date on GitHub

### First Time Setup

1. **Copy environment file:**
   ```bash
   cp .env.example .env
   ```

2. **Edit `.env` file:**
   Edit `.env` and fill in your **production** values:
   - Bot password
   - `TOKEN_ENCRYPTION_KEY` (see [Token encryption key](#token-encryption-key))
   - Google OAuth credentials (production)
   - VAPID keys
   - Production URLs

3. **Test your setup:**
   ```bash
   # Windows
   .\test-deployment.ps1
   
   # Linux/Mac
   chmod +x test-deployment.sh
   ./test-deployment.sh
   ```

4. **Deploy:**
   ```bash
   # Windows
   .\deploy.ps1
   
   # Linux/Mac
   chmod +x deploy.sh
   ./deploy.sh
   ```

## Deployment Process

The deployment script:
1. Verifies `.env` file and critical variables
2. Stops existing containers
3. Builds Docker images from GitHub `main` branch
4. Starts all production services
5. Shows container status

## Updating Production

Production runs on the ZimaOS server as the CasaOS app `fitapp-prod`. Update it over SSH as below, not with `deploy.sh` or the CasaOS page.

> **Don't save changes to `fitapp-prod` in CasaOS, or run `casaos-cli app-management apply` on it.** CasaOS first tries to download every image, but FitApp's images exist only on the server. The download fails and CasaOS puts the old settings back. On the way it can recreate other containers, the database included, and leave them stopped.

### Deploy new code

1. Merge the pull request into `main`. The images are built from GitHub, not from your checkout.
2. On the server, build the images. The app keeps running. `COMMIT` is the full ID of the commit on `main`. With a branch name, Docker could reuse an old build.

   ```bash
   COMMIT=<full commit ID>
   SHORT=$(echo $COMMIT | cut -c1-7)
   CLIENT_ID=$(docker image inspect fitapp-prod-frontend:latest --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n 's/^VITE_GOOGLE_CLIENT_ID=//p')

   for s in backend frontend bot; do
     docker build -f Dockerfile.$s -t fitapp-prod-$s:main-$SHORT \
       --build-arg GIT_BRANCH=$COMMIT \
       --build-arg VITE_GOOGLE_CLIENT_ID="$CLIENT_ID" \
       --build-arg VITE_API_URL=https://fitappbackend.herringm.com \
       --build-arg VITE_MATRIX_URL=http://synapse:8008 \
       "https://github.com/dbop14/FitApp.git#$COMMIT:production" || break
   done
   ```

   Only the frontend uses the `VITE_` values, so Docker may warn about them for the others. Go on only if all three builds succeed.
3. If backups are on, make one: `docker exec fitapp-prod-backup backup run`.
4. Keep the current images for a rollback, then switch:

   ```bash
   for s in backend frontend bot; do
     docker tag fitapp-prod-$s:latest fitapp-prod-$s:before-$SHORT
     docker tag fitapp-prod-$s:main-$SHORT fitapp-prod-$s:latest
   done
   sudo docker compose -p fitapp-prod -f /var/lib/casaos/apps/fitapp-prod/docker-compose.yml \
     up -d --no-deps --no-build --pull never backend frontend fitness-bot
   ```

   `--no-deps` leaves the databases and Synapse alone. Name only the services whose code changed, if you like: the bot is called `fitness-bot` here.
5. [Check that it works](#check-an-update).

**If recreating the bot fails with `invalid IP address in add-host`:** CasaOS has garbled a line in its compose file. Under `fitness-bot` and `extra_hosts`, change `host.docker.internal=host-gateway:` to `host.docker.internal:host-gateway`, as described in [Change a setting](#change-a-setting), and run the last command again.

### Change a setting

This is also how to add an environment variable. CasaOS's compose file holds the values themselves, secrets included, and only root can read it. Don't paste it anywhere.

```bash
FILE=/var/lib/casaos/apps/fitapp-prod/docker-compose.yml
sudo cp -p $FILE $FILE.before-change
sudo nano $FILE
sudo docker compose -p fitapp-prod -f $FILE config -q && echo OK    # only checks the file
sudo docker compose -p fitapp-prod -f $FILE up -d --no-deps --no-build --pull never backend
```

Name the service you changed instead of `backend`. Then [check that it works](#check-an-update) and delete the copy, because it holds secrets too: `sudo rm $FILE.before-change`.

`VITE_` values are built into the frontend, so changing one means building that image again.

### Check an update

```bash
docker ps -a --filter name=fitapp-prod --format '{{.Names}}  {{.Status}}'    # all are Up, none Created or Exited
curl https://fitappbackend.herringm.com/api/health
docker logs --tail 50 fitapp-prod-backend
```

Then open the app. If a container is `Created` or `Exited`, start it with `docker start <name>`, the database first.

### Roll back

`SHORT` is the version you are leaving:

```bash
for s in backend frontend bot; do docker tag fitapp-prod-$s:before-$SHORT fitapp-prod-$s:latest; done
```

Then run the `up` command from step 4 again. This doesn't undo changes to the database: check the pull request for those.

### Synapse

Synapse is pinned to `matrixdotorg/synapse:v1.164.2` in CasaOS's compose file. With `latest`, recreating the container could upgrade it unasked, and an upgrade can change its database in ways an older version can't read. To upgrade, make a backup and read [Synapse's upgrade notes](https://element-hq.github.io/synapse/latest/upgrade.html) first.

## Ports

Production uses different ports to avoid conflicts with development:

- **Frontend**: http://localhost:5173
- **Backend**: http://localhost:3000
- **Database**: localhost:27017
- **Synapse Chat**: http://localhost:8008

## Environment Variables

**Critical variables (must be set in `.env` file):**
- `BOT_PASSWORD` - Must be set
- `TOKEN_ENCRYPTION_KEY` - Encrypts stored connection tokens (see below)
- `GOOGLE_CLIENT_ID` - Production OAuth client ID
- `GOOGLE_CLIENT_SECRET` - Production OAuth secret
- `GOOGLE_REDIRECT_URI` - Production callback URL (e.g., `https://fitapp.herringm.com/api/auth/google/callback`)
- `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` - Push notification keys
- `VITE_API_URL` - Production API URL (e.g., `https://fitappbackend.herringm.com`)

**⚠️ Important:** If you get "OAuth client was deleted" errors, update your `.env` file with the new client ID above and rebuild containers.

### Token encryption key

The access and refresh tokens of connected Data Sources are encrypted in MongoDB with `TOKEN_ENCRYPTION_KEY`. The backend refuses to start without a valid key.

- **Create it once:** `openssl rand -base64 32`, then put the result in `.env` or Portainer's stack environment.
- **Keep a copy in a password manager**, away from the database and its backups. Anyone with both the key and a backup can read the tokens, so never put them in the same place.
- **If the key is lost or replaced,** everyone has to reconnect their Data Source. Stored tokens can't be recovered, but no health data, Challenges or points are lost: only the tokens are encrypted. Set a new key, restart the backend, and Users are asked to reconnect.
- **Tokens stored before encryption** keep working. To encrypt them, back up MongoDB and run this once after deploying:

  ```bash
  docker exec fitapp-prod-backend node scripts/encryptTokens.js          # counts them, changes nothing
  docker exec fitapp-prod-backend node scripts/encryptTokens.js --apply  # encrypts them
  ```

  It is safe to run twice, and while the app is running.
- **Backups made before that still contain readable tokens.** Delete them once you no longer need them.
- **Rolling back** to a version without encryption: it can't read encrypted tokens, so syncing stops until Users reconnect or you deploy the newer version again. Keep the key. After deploying the newer version again, rerun the script above.

## iOS Push Notifications (PWA)

To receive push notifications when the app is closed on iPhone:
- Install FitApp as a PWA: Safari → Share → Add to Home Screen.
- Enable notifications when prompted in the app.
- After deployments that change the service worker, remove and re-add the PWA if notifications stop arriving.

## Usage

### Start Production Environment

```bash
docker-compose up -d
```

### Stop Production Environment

```bash
docker-compose down
```

### View Logs

```bash
# All services
docker-compose logs -f

# Specific service
docker-compose logs -f backend
docker-compose logs -f frontend
docker-compose logs -f fitness-bot
```

### Restart a Service

```bash
docker-compose restart backend
```

### Rebuild After Code Changes

See [Updating Production](#updating-production).

## Differences from Development

| Feature | Production | Development |
|---------|------------|-------------|
| Code Source | GitHub (main branch) | Local volumes |
| Hot Reload | ❌ No | ✅ Yes |
| Rebuild on Changes | ✅ Yes | ❌ No |
| Database Volume | `mongo_data_prod` | `mongo_data_dev` |
| Network | `fitapp_prod` | `fitapp_dev` |
| Container Names | `fitapp-prod-*` | `fitapp-dev-*` |
| Ports | 3000, 5173, 8008 | 3001, 5174, 8009 |

## Production Checklist

Before deploying to production:

- [ ] All code tested on the dev stack
- [ ] Pull request merged to `main` on GitHub
- [ ] `.env` file configured with production values
- [ ] Environment variables verified
- [ ] Ports are available
- [ ] Database backup (if updating existing deployment)
- [ ] Cloudflare tunnel configured for production ports

## Troubleshooting

### Build Fails

- Check GitHub repository is accessible
- Verify `main` branch exists
- Check Docker has enough resources
- Review build logs: `docker-compose build --no-cache`

### Containers Won't Start

- Check logs: `docker-compose logs`
- Verify `.env` file has all required variables
- Check ports aren't in use
- Verify database volume exists

### Bot Connection Issues

- Verify bot password matches Matrix user
- Check Matrix container is running
- Review bot logs: `docker-compose logs fitness-bot`

### OAuth Errors (401: deleted_client or CORS errors)

If you see "OAuth client was deleted" or CORS errors:

1. **Update `.env` file** with the new client ID:
   ```
   GOOGLE_CLIENT_ID=200010665728-2vbrbqaqi1jmpps0m8tallirllsa84hd.apps.googleusercontent.com
   ```

2. **Rebuild containers** to get the latest code with CORS fixes:
   ```bash
   docker-compose down
   docker-compose build --no-cache
   docker-compose up -d
   ```

3. **Verify Google Cloud Console** has the correct authorized origins:
   - `https://fitapp.herringm.com`
   - `https://fitappbackend.herringm.com`
   - And authorized redirect URIs:
   - `https://fitapp.herringm.com/api/auth/google/callback`

## Security Notes

- **Never commit `.env` file** - It contains sensitive credentials
- **Use strong passwords** - Especially for bot and database
- **Keep secrets secure** - Rotate keys regularly, except `TOKEN_ENCRYPTION_KEY`: a new one means everyone reconnects
- **Monitor logs** - Check for unauthorized access

## Backup

Optional, and off until you switch it on. The `backup` container then makes an encrypted backup every night at 03:30 with [restic](https://restic.net) and removes old ones. Each backup holds:

- the FitApp database
- the Synapse (chat) database, in PostgreSQL or SQLite, whichever `homeserver.yaml` names
- uploaded photos
- Synapse's own files, including its signing key and passwords

### Switch it on

1. Add these to `.env`:

   ```bash
   COMPOSE_PROFILES=backup
   # best on another disk or machine than FitApp
   BACKUP_PATH=/path/to/a/folder
   # create one with: openssl rand -base64 32
   RESTIC_PASSWORD=
   # after how many days a backup is deleted
   BACKUP_KEEP_DAYS=
   ```

2. **Save `RESTIC_PASSWORD` and `TOKEN_ENCRYPTION_KEY` in a password manager.** Neither is in the backup. Without the password, no backup can be opened. Without the key, everyone has to reconnect their Data Source after a restore.
3. Build the image, create the backup repository once, and start:

   ```bash
   docker compose build backup
   docker compose run --rm backup init
   docker compose up -d backup
   ```

   It makes the first backup straight away. Follow it with `docker logs -f fitapp-prod-backup`.
4. Try a restore on another machine before you rely on it.

To save to the cloud instead of a folder, set `RESTIC_REPOSITORY` in `.env` to [any location restic supports](https://restic.readthedocs.io/en/stable/030_preparing_a_new_repo.html), and put its credentials in `production/backup.env`.

### Check that it works

`docker ps` shows `fitapp-prod-backup` as `unhealthy` about a minute after a backup fails, or when none has succeeded for 26 hours. If the very first backup fails, that takes 10 minutes. To get a message, create a check at a service such as [healthchecks.io](https://healthchecks.io) and set its address as `BACKUP_PING_URL`. FitApp calls it after every good backup, and the service warns you when a call doesn't come.

```bash
docker exec fitapp-prod-backup backup list   # show the backups
docker exec fitapp-prod-backup backup run    # back up now, for example before an update
```

### How long data is kept

A backup is deleted before it is `BACKUP_KEEP_DAYS` days old, also when newer backups fail. There are two exceptions: the latest backup always stays, and nothing is deleted while the container isn't running.

- **If something else copies the backup folder,** its retention comes on top. With 14 days here and 14 days of versions there, deleted data can exist for 28 days.
- The privacy policy tells Users how long backups are kept. Make sure that what it says covers every copy, including backups you made by hand.

### Restore

A restore only writes into an empty FitApp, and stops without changing anything if it finds data.

**On a new server:** copy your `.env`, with the same `RESTIC_PASSWORD` and `TOKEN_ENCRYPTION_KEY`. If you use `backup.env`, copy that too. Make the backup folder available at `BACKUP_PATH`. Then:

```bash
docker network create fitapp   # if it doesn't exist yet
docker compose up -d --wait mongoosedb synapse-postgres
docker exec fitapp-prod-db mongo --quiet --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'mongoosedb:27017'}]})"
docker compose build restore
docker compose run --rm restore
docker compose up -d
```

**On the same server,** first stop FitApp, then delete what is there. **This can't be undone:** make sure `backup list` shows the backup you need.

```bash
docker compose stop backend fitness-bot synapse frontend backup
docker exec fitapp-prod-db mongo fitapp --quiet --eval "db.dropDatabase()"
docker exec fitapp-prod-synapse-postgres sh -c 'dropdb -U "$POSTGRES_USER" "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" --template=template0 --encoding=UTF8 --locale=C "$POSTGRES_DB"'
docker compose build restore
docker compose run --rm --entrypoint find restore /data/uploads /data/synapse -mindepth 1 -delete
docker compose run --rm restore
docker compose up -d
```

To restore an older backup, take its ID from `backup list` and replace the restore line with `docker compose run --rm restore restore <ID>`.

**After any restore:**

- Data that Users deleted after that backup is back. Ask them to delete it again, or do it for them.
- Some Users may have to reconnect their Data Source, because WHOOP and Oura replace their tokens regularly.

### Test the backup script

`production/backup/test.sh` backs up made-up data, restores it and compares, with its own temporary servers. The tools it needs are listed at the top of the file.
