#!/usr/bin/env bash
# Installs the ghostbuild command: curl -fsSL https://ghostbuild.dev/install.sh | bash
set -euo pipefail

main() {
  local host="${GHOSTBUILD_HOST:-https://ghostbuild.dev}"
  host="${host%/}"
  local dir="${GHOSTBUILD_INSTALL_DIR:-$HOME/.local/bin}"
  local target="$dir/ghostbuild"
  local tmp version

  command -v curl >/dev/null 2>&1 || { echo "ghostbuild needs curl." >&2; exit 1; }
  command -v git >/dev/null 2>&1 || echo "Note: ghostbuild needs git too; install it before cloning projects." >&2

  mkdir -p "$dir"
  tmp="$(mktemp "$dir/.ghostbuild.XXXXXX")"
  trap 'rm -f "$tmp"' EXIT
  echo "Downloading $host/cli/ghostbuild"
  curl -fsSL "$host/cli/ghostbuild" -o "$tmp"
  chmod +x "$tmp"
  if ! version="$("$tmp" --version 2>&1)"; then
    echo "The downloaded ghostbuild doesn't run: $version" >&2
    exit 1
  fi
  mv -f "$tmp" "$target"
  trap - EXIT
  echo "Installed $version to $target"

  echo "Installing the ghostbuild skill for coding agents."
  GHOSTBUILD_HOST="$host" "$target" skill install

  case ":$PATH:" in
    *":$dir:"*) ;;
    *)
      echo
      echo "$dir isn't on your PATH. Add it to your shell profile (~/.zshrc or ~/.bashrc):"
      echo "  export PATH=\"$dir:\$PATH\""
      ;;
  esac

  echo
  echo "Next: ghostbuild auth login"
}

main "$@"
