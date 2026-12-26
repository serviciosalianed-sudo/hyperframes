# AlianeD · E-edicion-hyperframes: servidor de render de HyperFrames construido desde ESTE repositorio
# (fork serviciosalianed-sudo/hyperframes, al día con heygen-com/hyperframes), no desde npm.
# Basado en packages/gcp-cloud-run/Dockerfile de HeyGen (Apache 2.0); cambios: arm64, sin Cloud Run,
# servidor público del producer con token, usuario sin privilegios.
# Contexto de build: la RAÍZ del repo (lo pone alianed/docker-compose.yml).
#   docker build -f alianed/Dockerfile -t alianed-hyperframes .
FROM node:22.23.5-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee AS beginframe-contract

# ── System dependencies (identical set to the producer's render image) ───────
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    unzip \
    xz-utils \
    libgbm1 \
    libnss3 \
    libatk-bridge2.0-0 \
    libdrm2 \
    libxcomposite1 \
    libxdamage1 \
    libxrandr2 \
    libcups2 \
    libasound2 \
    libpangocairo-1.0-0 \
    libxshmfence1 \
    libgtk-3-0 \
    fonts-liberation \
    fonts-noto-color-emoji \
    fonts-noto-cjk \
    fonts-noto-core \
    fonts-noto-extra \
    fonts-noto-ui-core \
    fonts-freefont-ttf \
    fonts-dejavu-core \
    fontconfig \
    && rm -rf /var/lib/apt/lists/* \
    && apt-get clean \
    && fc-cache -fv

# ── FFmpeg (pinned) ──────────────────────────────────────────────────────────
# One pinned static build (BtbN n8.1.2) instead of Debian's apt ffmpeg, so
# regression baselines and the shipped images use the same FFmpeg version.
# Bump the URL and sha256 together, and keep in sync with the other Dockerfiles
# and .github/actions/install-ffmpeg-linux/action.yml.
ARG TARGETARCH
ARG FFMPEG_RELEASE=https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-08-31-13-27
ARG FFMPEG_BUILD=ffmpeg-n8.1.2-50-g1a748fe2cd
ARG FFMPEG_SHA256_AMD64=c733b4b2951e5957e15505f788b2c65a7a41b6da4b289e295852cc38079b4d2b
ARG FFMPEG_SHA256_ARM64=ae5da4f51b9052390f414005f8ab26c1eed1268f327cce7cb79aa076b29bd66e
RUN ARCH="${TARGETARCH:-$(uname -m)}"; \
    case "$ARCH" in \
      amd64|x86_64) FF_ARCH=linux64; FF_SHA256="$FFMPEG_SHA256_AMD64" ;; \
      arm64|aarch64) FF_ARCH=linuxarm64; FF_SHA256="$FFMPEG_SHA256_ARM64" ;; \
      *) echo "unsupported TARGETARCH '$ARCH'" >&2; exit 1 ;; \
    esac \
    && curl -fsSL -o /tmp/ffmpeg.tar.xz "$FFMPEG_RELEASE/$FFMPEG_BUILD-$FF_ARCH-gpl-8.1.tar.xz" \
    && echo "$FF_SHA256  /tmp/ffmpeg.tar.xz" | sha256sum -c - \
    && tar -xJf /tmp/ffmpeg.tar.xz -C /usr/local/bin --strip-components=2 --wildcards '*/bin/ffmpeg' '*/bin/ffprobe' \
    && rm /tmp/ffmpeg.tar.xz \
    && ffmpeg -version | grep -F "ffmpeg version ${FFMPEG_BUILD#ffmpeg-}" \
    && ffprobe -version | grep -F "ffprobe version ${FFMPEG_BUILD#ffmpeg-}"

# ── chrome-headless-shell (deterministic BeginFrame capture) ─────────────────
# Pinned deliberately. The build-stage contract probe below launches this
# exact executable and requires a renderer-ready warm-up plus a PNG-returning
# HeadlessExperimental.beginFrame before the image can build. Chrome for Testing
# publishes no linux arm64 headless shell and no checksums, so the sha256 below
# was taken from the archive itself; bump the version and hash together.
ARG CHROME_HEADLESS_SHELL_VERSION=158.0.8127.88
ARG CHROME_HEADLESS_SHELL_SHA256_AMD64=63401333cc587645bfaeea7f0c90958b327d249251e23954a47f30112ca23d5b
# arm64 (servidor Oracle ARM): Chrome for Testing no publica headless shell para arm64; se usa el de Playwright, versión fijada.
ARG PLAYWRIGHT_VERSION=1.61.1
RUN mkdir -p /opt/chrome \
    && case "$TARGETARCH" in \
      amd64) \
        curl -fsSL -o /tmp/chs.zip "https://storage.googleapis.com/chrome-for-testing-public/$CHROME_HEADLESS_SHELL_VERSION/linux64/chrome-headless-shell-linux64.zip" \
        && echo "$CHROME_HEADLESS_SHELL_SHA256_AMD64  /tmp/chs.zip" | sha256sum -c - \
        && unzip -q /tmp/chs.zip -d /opt && rm /tmp/chs.zip \
        && ln -s /opt/chrome-headless-shell-linux64/chrome-headless-shell /opt/chrome/chrome-headless-shell ;; \
      arm64) \
        PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright npx --yes "playwright-core@${PLAYWRIGHT_VERSION}" install chromium-headless-shell \
        && ln -s "$(find /opt/ms-playwright -name headless_shell -type f | head -n 1)" /opt/chrome/chrome-headless-shell ;; \
      *) echo "arquitectura no soportada: $TARGETARCH" >&2; exit 1 ;; \
    esac \
    && /opt/chrome/chrome-headless-shell --version

# The chromium.ts resolver reads this first; pointing the engine straight at
# the symlinked binary avoids the runtime cache scan.
ENV HYPERFRAMES_CHROME_PATH=/opt/chrome/chrome-headless-shell
ENV PRODUCER_HEADLESS_SHELL_PATH=/opt/chrome/chrome-headless-shell
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
ENV CONTAINER=true

WORKDIR /app

# Install bun (the repo's package manager / build driver). Pin the version:
# the container runs `bun dist/server.js` and relies on bun's ESM `require`
# interop to load the producer bundle, so a future bun release changing that
# behaviour shouldn't silently break the next image rebuild. The sha256s are
# from the release's SHASUMS256.txt; bump the version and both hashes together.
ARG BUN_VERSION=1.4.4
ARG BUN_SHA256_AMD64=bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c
ARG BUN_SHA256_ARM64=baa6bb36f51d6e58561e02bbea825038a9df454f673d6d776e8bbf86f8c7850e
RUN ARCH="${TARGETARCH:-$(uname -m)}"; \
    case "$ARCH" in \
      amd64|x86_64) BUN_ARCH=x64; BUN_SHA256="$BUN_SHA256_AMD64" ;; \
      arm64|aarch64) BUN_ARCH=aarch64; BUN_SHA256="$BUN_SHA256_ARM64" ;; \
      *) echo "unsupported TARGETARCH '$ARCH'" >&2; exit 1 ;; \
    esac \
    && curl -fsSL -o /tmp/bun.zip "https://github.com/oven-sh/bun/releases/download/bun-v$BUN_VERSION/bun-linux-$BUN_ARCH.zip" \
    && echo "$BUN_SHA256  /tmp/bun.zip" | sha256sum -c - \
    && mkdir -p /root/.bun/bin \
    && unzip -q -j /tmp/bun.zip "bun-linux-$BUN_ARCH/bun" -d /root/.bun/bin \
    && rm /tmp/bun.zip \
    && /root/.bun/bin/bun --version | grep -Fx "$BUN_VERSION"
ENV PATH="/root/.bun/bin:$PATH"

# Install workspace dependencies. Copy manifests first for layer caching.
COPY package.json bun.lock ./
COPY packages/share/package.json packages/share/package.json
COPY packages/share/tsconfig.json packages/share/tsconfig.json
COPY packages/share/src/ packages/share/src/
COPY packages/share/scripts/ packages/share/scripts/
COPY packages/core/package.json packages/core/package.json
COPY packages/engine/package.json packages/engine/package.json
COPY packages/player/package.json packages/player/package.json
COPY packages/producer/package.json packages/producer/package.json
COPY packages/cli/package.json packages/cli/package.json
COPY packages/studio/package.json packages/studio/package.json
COPY packages/shader-transitions/package.json packages/shader-transitions/package.json
COPY packages/aws-lambda/package.json packages/aws-lambda/package.json
COPY packages/gcp-cloud-run/package.json packages/gcp-cloud-run/package.json
COPY packages/lint/package.json packages/lint/package.json
COPY packages/parsers/package.json packages/parsers/package.json
# The share prepare script typechecks its parser imports during bun install.
COPY packages/parsers/src/ packages/parsers/src/
COPY packages/sdk/package.json packages/sdk/package.json
COPY packages/sdk-playground/package.json packages/sdk-playground/package.json
COPY packages/inspector/package.json packages/inspector/package.json
COPY packages/studio-server/package.json packages/studio-server/package.json
COPY scripts/package-subpaths.mjs scripts/package-subpaths.mjs
COPY scripts/tsc-build.mjs scripts/tsc-build.mjs
# A corrupt tarball extraction can print an error and then hang instead of
# exiting (seen in Dockerfile.test, run 35468046055). Bound each attempt and
# retry once, so a prod deploy build fails fast instead of hanging.
RUN timeout 300 bun install --frozen-lockfile \
    || timeout 300 bun install --frozen-lockfile

# Fail the image build closed if the packaged executable cannot perform the
# same BeginFrame operation the distributed renderer relies on. Generate the
# argument list with the production engine helper so a launcher-flag regression
# invalidates this layer and fails the contract instead of testing a duplicate
# hard-coded profile.
COPY packages/core/ packages/core/
COPY packages/parsers/ packages/parsers/
COPY packages/engine/ packages/engine/
COPY packages/aws-lambda/scripts/probe-beginframe.ts packages/aws-lambda/scripts/probe-beginframe.ts
RUN bun -e 'import { buildChromeArgs } from "./packages/engine/src/services/browserManager.ts"; await Bun.write("/tmp/hf-gcp-chrome-args.json", JSON.stringify(buildChromeArgs({ width: 800, height: 600, captureMode: "beginframe", platform: "linux" }, { browserGpuMode: "software" })))' \
    && bun packages/aws-lambda/scripts/probe-beginframe.ts \
      --executable-path /opt/chrome/chrome-headless-shell \
      --launch-args-json /tmp/hf-gcp-chrome-args.json

# Reports whether this exact pinned binary gets a hardware WebGPU adapter. A software-only
# host reports "no usable adapter" without failing the build; its WebGPU compositions refuse
# to render at run time. A real script file, not an inline `bun -e` eval: the eval's
# synthetic `/app/[eval]` path can't resolve the workspace-hoisted `puppeteer-core`.
COPY packages/aws-lambda/scripts/probe-webgpu-adapter.ts packages/aws-lambda/scripts/probe-webgpu-adapter.ts
RUN bun packages/aws-lambda/scripts/probe-webgpu-adapter.ts \
      --executable-path /opt/chrome/chrome-headless-shell

# CI targets `beginframe-contract` directly, so pin/probe changes do not need
# the full monorepo build merely to verify browser capability. The deployable
# image continues from the already-proven binary and installed workspaces.
FROM beginframe-contract AS runtime

# Copy source for the packages the render path needs, plus the shared post-emit
# import rewrite their builds run.
COPY scripts/rewrite-relative-import-extensions.mjs scripts/rewrite-relative-import-extensions.mjs
COPY packages/core/ packages/core/
COPY packages/engine/ packages/engine/
COPY packages/producer/ packages/producer/
COPY packages/gcp-cloud-run/ packages/gcp-cloud-run/
COPY packages/lint/ packages/lint/
COPY packages/parsers/ packages/parsers/
COPY packages/share/ packages/share/
COPY packages/sdk/ packages/sdk/
COPY packages/sdk-playground/ packages/sdk-playground/
COPY packages/studio-server/ packages/studio-server/

# Build workspace dependencies before the producer bundle. The published
# workspace packages are not prebuilt in a fresh clone, so producer's esbuild
# resolution otherwise fails on parsers/core compiler entrypoints. Core's build
# also generates the embedded font data, so glyph layout matches production.
RUN bun run --cwd packages/parsers build \
    && bun run --cwd packages/share build \
    && bun run --cwd packages/lint build \
    && bun run --cwd packages/studio-server build \
    && bun run --cwd packages/core build \
    && bun run --cwd packages/core build:hyperframes-runtime:modular \
    && bun run --cwd packages/sdk build \
    && bun run --cwd packages/sdk-playground build \
    && bun run --cwd packages/engine build \
    && bun run --cwd packages/producer build

# ── Servicio de AlianeD (E · Edición) ────────────────────────────────────────
# Servidor HTTP oficial de @hyperframes/producer (POST /render con token, GET /outputs/<id>),
# detrás de alianed/fila.ts: tope de fila y tiempo máximo por render.
COPY alianed/fila.ts alianed/fila.ts
ENV HYPERFRAMES_NO_TELEMETRY=1 DO_NOT_TRACK=1 HYPERFRAMES_NO_CAPTURE_DOTENV=1 NODE_ENV=production \
    PRODUCER_HOST=0.0.0.0 PRODUCER_PORT=9847 PRODUCER_DISABLE_HEALTH_WORKER=1 \
    PRODUCER_RESTRICT_PAGE_NETWORK=true PRODUCER_MAX_CONCURRENT_RENDERS=1 \
    HYPERFRAMES_MAX_EN_FILA=3 HYPERFRAMES_MAX_RENDER_MS=600000 \
    PRODUCER_PROJECTS_DIR=/data/proyectos PRODUCER_RENDERS_DIR=/data/renders

# Usuario sin privilegios: bun pasa a /usr/local/bin para que lo pueda ejecutar.
RUN cp /root/.bun/bin/bun /usr/local/bin/bun \
    && useradd --create-home --uid 10001 hf \
    && mkdir -p /data/proyectos /data/renders && chown -R hf:hf /data && chmod 700 /data/proyectos /data/renders
USER hf
ENV PATH="/usr/local/bin:$PATH"

EXPOSE 9847
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=5 \
  CMD bun -e "fetch('http://127.0.0.1:9847/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
WORKDIR /app/packages/producer
CMD ["bun", "/app/alianed/fila.ts"]
