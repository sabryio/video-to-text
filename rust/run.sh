#!/bin/bash
# Runs فيديو إلى نص (Rust + GPUI). The one command, on a machine that has a
# display: ./run.sh [file]
set -euo pipefail
cd "$(dirname "$0")"

# This box has libfontconfig.so.1 and the X libraries but not their -dev
# packages, so the build needs the dlopen escape hatch and a directory of
# .so symlinks. On a normal desktop neither line is needed.
if [ -z "${RUST_FONTCONFIG_DLOPEN:-}" ] && [ ! -f /usr/lib/x86_64-linux-gnu/pkgconfig/fontconfig.pc ]; then
  export RUST_FONTCONFIG_DLOPEN=1
  mkdir -p /tmp/devlibs
  for f in /usr/lib/x86_64-linux-gnu/libxcb.so.* /usr/lib/x86_64-linux-gnu/libX11.so.* \
           /usr/lib/x86_64-linux-gnu/libX11-xcb.so.* /usr/lib/x86_64-linux-gnu/libxcb-*.so.* \
           /usr/lib/x86_64-linux-gnu/libXcursor.so.* /usr/lib/x86_64-linux-gnu/libXrandr.so.* \
           /usr/lib/x86_64-linux-gnu/libXi.so.* /usr/lib/x86_64-linux-gnu/libXrender.so.* \
           /usr/lib/x86_64-linux-gnu/libwayland-client.so.* /usr/lib/x86_64-linux-gnu/libwayland-cursor.so.* \
           /usr/lib/x86_64-linux-gnu/libxkbcommon.so.* /usr/lib/x86_64-linux-gnu/libxkbcommon-x11.so.*; do
    [ -e "$f" ] || continue
    ln -sf "$f" "/tmp/devlibs/$(basename "$f" | sed -E 's/\.so\.[0-9.]+$/.so/')"
  done
  export RUSTFLAGS="${RUSTFLAGS:-} -L /tmp/devlibs"
fi

cargo build --release
exec ./target/release/video2text "$@"
