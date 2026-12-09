#!/bin/sh
# Entry program of the Signal bridge image (T-392). It exists for one reason: a platform volume is often mounted
# owned by root, and the relay and signal-cli must not run as root. Started as root it does exactly two things:
# makes sure /data exists and belongs to the service user, then replaces itself (exec) with the command under that
# user, with every privilege dropped and no way to get them back. Started as any other user it only runs the command.
# It prints nothing and never reads or prints a variable.
set -eu

SERVICE_UID=10001
SERVICE_GID=10001

if [ "$(id -u)" = "0" ]; then
  mkdir -p /data
  chown -R -h "${SERVICE_UID}:${SERVICE_GID}" /data
  exec setpriv --reuid="${SERVICE_UID}" --regid="${SERVICE_GID}" --clear-groups --inh-caps=-all --bounding-set=-all --no-new-privs -- "$@"
fi
exec "$@"
