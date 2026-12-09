# The Signal bridge image (T-392; spec docs/specs/signal.md 4.2). ONE image, built with the REPOSITORY ROOT as the
# build context (`docker build -f services/signal-bridge/Dockerfile .`): it needs packages/signal-wire as well.
# Everything is copied by name; nothing else of the repository reaches the build, and the final stage holds no source
# of the portal and no development dependency.
#
# The Java and Node base images are pinned by digest. To move to a newer one, read the new digest from the image
# registry, change the lines below, and run the smoke steps in services/signal-bridge/README.md.

# ---- build stage: fetch and check signal-cli, bundle the relay -------------------------------------------------
FROM node:22.23.4-bookworm-slim@sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d AS build
WORKDIR /build

# signal-cli: exactly the file named in signal-cli.version; the build stops if its SHA-256 differs.
COPY services/signal-bridge/signal-cli.version services/signal-bridge/signal-cli.version
COPY services/signal-bridge/scripts/fetch-signal-cli.mjs services/signal-bridge/scripts/fetch-signal-cli.mjs
RUN node services/signal-bridge/scripts/fetch-signal-cli.mjs services/signal-bridge/signal-cli.version /build/signal-cli.tar.gz \
 && mkdir /build/signal-cli \
 && tar -xzf /build/signal-cli.tar.gz -C /build/signal-cli --strip-components=1 \
 && unlink /build/signal-cli.tar.gz

# build tools (esbuild and zod), locked with integrity hashes; no install scripts run
COPY services/signal-bridge/bundle/package.json services/signal-bridge/bundle/package-lock.json /build/tools/
RUN cd /build/tools && npm ci --ignore-scripts --no-audit --no-fund

# the relay and the wire package, as one file
COPY packages/signal-wire/package.json packages/signal-wire/package.json
COPY packages/signal-wire/src packages/signal-wire/src
COPY services/signal-bridge/package.json services/signal-bridge/package.json
COPY services/signal-bridge/src services/signal-bridge/src
RUN NODE_PATH=/build/tools/node_modules /build/tools/node_modules/.bin/esbuild services/signal-bridge/src/main.ts \
      --bundle --platform=node --target=node22 --format=esm --legal-comments=none \
      --alias:@nichols/signal-wire=/build/packages/signal-wire/src/index.ts \
      --outfile=/build/out/dist/main.mjs

# ---- final stage: Java runtime, Node, tini, signal-cli, the relay -----------------------------------------------
FROM eclipse-temurin:25-jre@sha256:dfc3c9a1ed9f76349636383b3d207457dbf79738a392d6318a02a4f893931658

# tini: process 1 (passes stop signals on, collects finished child processes). util-linux (setpriv) is part of the base.
RUN apt-get update \
 && apt-get install -y --no-install-recommends tini \
 && find /var/lib/apt/lists -type f -delete \
 && groupadd --system --gid 10001 bridge \
 && useradd --system --uid 10001 --gid 10001 --home-dir /tmp --no-create-home --shell /usr/sbin/nologin bridge

COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=build /build/signal-cli /opt/signal-cli
RUN ln -s /opt/signal-cli/bin/signal-cli /usr/local/bin/signal-cli

WORKDIR /app
COPY --from=build /build/out/dist/main.mjs /app/dist/main.mjs
COPY services/signal-bridge/signal-cli.version /app/signal-cli.version
COPY --chmod=0755 services/signal-bridge/entrypoint.sh /app/entrypoint.sh

# HOME and TMPDIR for signal-cli's Java runtime; the volume is mounted by the platform at /data (no VOLUME line).
ENV HOME=/tmp TMPDIR=/tmp NODE_ENV=production

# tini -> entry program (root only to give /data to the service user, then setpriv drops to it for good) -> relay -> signal-cli.
# Nothing is published but the platform's PORT.
ENTRYPOINT ["/usr/bin/tini", "--", "/app/entrypoint.sh"]
CMD ["node", "/app/dist/main.mjs"]
