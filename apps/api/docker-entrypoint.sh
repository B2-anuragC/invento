#!/bin/sh
# Starts the API as the unprivileged "node" user.
#
# Render mounts the persistent upload disk at run time, owned by root, and
# uploads written by earlier (root) releases are root-owned too. So the
# container starts as root only long enough to hand the upload folder to
# "node", then drops privileges for the migrations and the server itself.
set -eu
UPLOADS="${UPLOAD_STORAGE_PATH:-/app/uploads}"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$UPLOADS"
  # Only entries not yet owned by node: fast after the first start.
  find "$UPLOADS" ! -user node -exec chown node:node {} +
  exec setpriv --reuid=node --regid=node --init-groups env HOME=/home/node "$0" "$@"
fi
npx prisma migrate deploy --schema=./prisma/schema.prisma
exec node dist/main
