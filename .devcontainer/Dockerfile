FROM ubuntu:24.04

ARG USERNAME=vscode
ARG USER_UID=1000
ARG USER_GID=$USER_UID

ENV DEBIAN_FRONTEND=noninteractive

RUN <<EOF
  set -eux
  apt-get update
  apt-get install -y --no-install-recommends \
    locales sudo ca-certificates curl wget git \
    build-essential ripgrep fd-find jq tree unzip zip file \
    xxd bsdextrautils binutils poppler-utils \
    less vim bash-completion python3-venv
  locale-gen en_US.UTF-8
  rm -rf /var/lib/apt/lists/*
EOF

RUN <<EOF
  set -eux
  userdel -r ubuntu
  groupadd --gid "$USER_GID" "$USERNAME"
  useradd --uid "$USER_UID" --gid "$USER_GID" -m -s /bin/bash "$USERNAME"
  echo "$USERNAME ALL=(root) NOPASSWD:ALL" > "/etc/sudoers.d/$USERNAME"
  chmod 0440 "/etc/sudoers.d/$USERNAME"
EOF

RUN mkdir -p /workdir && chown $USER_UID:$USER_GID /workdir

WORKDIR /workdir
USER $USERNAME

ENV PATH="/home/$USERNAME/.local/bin:${PATH}"

RUN curl -fsSL https://claude.ai/install.sh | bash
RUN mkdir -p /home/vscode/.claude

# Restore apt's default frontend so interactive apt use in the container works normally.
ENV DEBIAN_FRONTEND=dialog
