# SPDX-License-Identifier: AGPL-3.0-or-later
# Base images by digest; the tag in the comment is what Dependabot follows.

# node:26-slim
FROM node:26-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389 AS build
WORKDIR /src
RUN npm install -g pnpm@10.34.9 bun@1.4.5
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/server/package.json apps/server/
COPY packages/core/package.json packages/core/
COPY packages/dac-client/package.json packages/dac-client/
COPY packages/dac-conformance/package.json packages/dac-conformance/
COPY packages/driver-didit/package.json packages/driver-didit/
COPY packages/driver-eudi/package.json packages/driver-eudi/
COPY packages/driver-mock/package.json packages/driver-mock/
COPY packages/driver-yoti/package.json packages/driver-yoti/
COPY packages/formats/package.json packages/formats/
COPY spec/package.json spec/
RUN pnpm install --frozen-lockfile --filter @herodes/server...
COPY tsconfig.base.json ./
COPY spec spec
COPY packages packages
COPY apps apps
RUN pnpm --filter @herodes/server build

# oven/bun:1.4.5-slim
FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643
ARG VERSION=0.0.0-dev
ARG GIT_SHA=""
ARG BUILT_AT=""
WORKDIR /app
COPY --from=build /src/apps/server/dist/herodes.js /app/herodes.js
COPY LICENSE /app/LICENSE
RUN printf '%s\n' "$VERSION ($GIT_SHA, $BUILT_AT)" > /app/VERSION && \
    printf '#!/bin/sh\nexec bun /app/herodes.js "$@"\n' > /usr/local/bin/herodes && \
    chmod 0755 /usr/local/bin/herodes
ENV HERODES_PORT=8080 \
    NODE_ENV=production
EXPOSE 8080
USER bun
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["bun", "/app/herodes.js", "healthcheck"]
ENTRYPOINT ["bun", "/app/herodes.js"]
CMD ["serve"]
