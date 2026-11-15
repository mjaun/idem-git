FROM ubuntu:24.04

ARG USERNAME=vscode
ARG USER_UID=1000
ARG USER_GID=$USER_UID

ENV DEBIAN_FRONTEND=noninteractive

# Base tools: git, a compiler toolchain, search and inspection utilities, and the en_US.UTF-8 locale.
RUN <<EOF
  set -eux
  apt-get update
  apt-get install -y --no-install-recommends \
    locales sudo ca-certificates curl wget git \
    build-essential ripgrep fd-find jq tree unzip zip file \
    less vim bash-completion python3-venv xz-utils
  locale-gen en_US.UTF-8
  rm -rf /var/lib/apt/lists/*
EOF

# Node.js for building, testing and packaging the extension.
ARG NODE_VERSION=22.21.1
RUN curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
  | tar -xJ -C /usr/local --strip-components=1 --no-same-owner

# Shared libraries and fonts that the headless Chromium of the end-to-end tests needs.
# Keep the version equal to the playwright-core the test harness installs.
ARG PLAYWRIGHT_VERSION=1.65.1
RUN <<EOF
  set -eux
  apt-get update
  npx -y "playwright-core@${PLAYWRIGHT_VERSION}" install-deps chromium
  rm -rf /var/lib/apt/lists/* /root/.npm
EOF

# Replace the stock ubuntu user with the dev user, with passwordless sudo.
RUN <<EOF
  set -eux
  userdel -r ubuntu
  groupadd --gid "$USER_GID" "$USERNAME"
  useradd --uid "$USER_UID" --gid "$USER_GID" -m -s /bin/bash "$USERNAME"
  echo "$USERNAME ALL=(root) NOPASSWD:ALL" > "/etc/sudoers.d/$USERNAME"
  chmod 0440 "/etc/sudoers.d/$USERNAME"
EOF

# The workspace is bind-mounted here; the dev user must own the mount point.
RUN mkdir -p /workdir && chown $USER_UID:$USER_GID /workdir

# Everything from here on runs as the dev user.
WORKDIR /workdir
USER $USERNAME

# Claude Code; its configuration directory is a volume, so create it with the right owner.
RUN curl -fsSL https://claude.ai/install.sh | bash
RUN mkdir -p /home/vscode/.claude
ENV PATH="/home/$USERNAME/.local/bin:${PATH}"

# The Chromium build itself, into ~/.cache/ms-playwright.
RUN npx -y "playwright-core@${PLAYWRIGHT_VERSION}" install chromium-headless-shell \
  && rm -rf "/home/$USERNAME/.npm/_npx"

ENV DEBIAN_FRONTEND=dialog
