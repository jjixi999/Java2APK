# Deployment

None of the Docker files here have been built or run yet. Test them on a staging machine first.

## Docker Compose (Linux host with a domain name)

```bash
cp .env.example .env        # set DOMAIN, KEYSTORE_PASSWORD, DOCKER_GID (and GOOGLE_CLIENT_ID if wanted)
sudo mkdir -p /srv/java2apk && sudo chown 1000:1000 /srv/java2apk
docker build -f worker/scripts/Dockerfile -t java2apk-builder .
docker compose up -d --build
docker compose run --rm backend node scripts/set-owner-password.js
```

Services: `frontend` (Caddy, HTTPS), `backend` (API and pages), `worker` (builds), `redis` (queue).
The database is SQLite inside `DATA_DIR`. Run one worker per database.

## Gradle projects

1. `docker build -f deploy/Dockerfile.gradle-builder -t java2apk-gradle-builder .`
2. Gradle must download dependencies. Create a Docker network that can reach only the Maven repositories
   (through a filtering proxy) and set `GRADLE_NETWORK` to its name. Do not use an unrestricted network:
   build scripts are arbitrary code.
3. Owner: System settings > Allow Gradle projects.
4. Raise the build memory limit (4096 MB is a sensible start).

## Migrating an existing installation

On first start the database is upgraded automatically. A full copy is written next to it first
(`java2apk.db.backup-v...`). Uploads, APKs and keys are not moved. Stop the old web server and worker
before starting the new ones. To roll back: stop, restore the copy over `java2apk.db`, and run the old code.

Accounts that signed up under the old rules and are still pending stay pending until you activate them.

## Backups

`npm run backup -- /secure/place` (or `docker compose run --rm -v /secure/place:/backup backend node scripts/backup.js /backup`).
The backup contains signing keys. Restore by stopping the services and copying the files into `STORAGE_DIR`.

## Monitoring and logs

- `GET /healthz` for uptime checks. The admin overview shows whether the worker is alive.
- `docker compose logs -f backend worker` for server logs; build logs and the audit log are in the dashboard.
