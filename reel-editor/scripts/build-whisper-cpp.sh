#!/bin/bash
# Pinned whisper.cpp for Greg's MacBook (no Homebrew there): a static Metal build of whisper-cli from tag v1.9.6,
# plus the pinned ggml large-v3-turbo model. Greg's Macs only; client kits never run this. (Greg 2026-11-28, "Ok do it")
#
#   scripts/build-whisper-cpp.sh [--source <whisper.cpp checkout at v1.9.6>] [--model <ggml-large-v3-turbo.bin>]
#
# Installs to ~/.local/share/reel-editor/whisper-cpp/1.9.6/bin/whisper-cli and .../whisper-cpp/models/, the places
# src/whisper-cpp.mjs looks. Every input is checked: the source commit, CMake's version, the model's sha256. Builds in
# a temp folder and swaps the finished binary in, so a failed build leaves the working one alone. The Mini uses
# Homebrew's whisper.cpp 1.9.6 instead (`brew pin whisper.cpp ggml` holds it there).
set -euo pipefail

VERSION=1.9.6
TAG=v1.9.6
COMMIT=96ec4d9823e9d0211944172da35f9f29134af990
REPO=https://github.com/ggml-org/whisper.cpp.git
CMAKE_PIN=4.4.5
MODEL_FILE=ggml-large-v3-turbo.bin
MODEL_SHA=1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69
MODEL_URL=https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin

HOME_DIR="$HOME/.local/share/reel-editor/whisper-cpp"
DEST="$HOME_DIR/$VERSION"
SOURCE="" MODEL=""
while [ $# -gt 0 ]; do
  case "$1" in
    --source) SOURCE="$2"; shift 2 ;;
    --model) MODEL="$2"; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

say() { echo "[whisper.cpp] $*"; }
[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || { echo "Apple silicon Macs only" >&2; exit 1; }
xcrun --find clang >/dev/null 2>&1 || { echo "Apple's Command Line Tools are needed (xcode-select --install)" >&2; exit 1; }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/whisper-cpp-build.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

# CMake: the one on PATH when it is the pinned version, else a private copy from PyPI in the build-tools venv.
CMAKE="$(command -v cmake || true)"
if [ -z "$CMAKE" ] || [ "$("$CMAKE" --version | head -1 | awk '{print $3}')" != "$CMAKE_PIN" ]; then
  TOOLS="$HOME_DIR/build-tools"
  if [ ! -x "$TOOLS/bin/cmake" ] || [ "$("$TOOLS/bin/cmake" --version | head -1 | awk '{print $3}')" != "$CMAKE_PIN" ]; then
    say "getting CMake $CMAKE_PIN"
    /usr/bin/python3 -m venv "$TOOLS"
    "$TOOLS/bin/python" -m pip install --quiet --disable-pip-version-check "cmake==$CMAKE_PIN"
  fi
  CMAKE="$TOOLS/bin/cmake"
fi

# Source: a given checkout or a fresh shallow clone of the tag; either way it must be the pinned commit, unmodified.
if [ -n "$SOURCE" ]; then
  SRC="$WORK/src"; git clone --quiet --no-local "$SOURCE" "$SRC"; git -C "$SRC" checkout --quiet "$COMMIT"
else
  SRC="$WORK/src"; git clone --quiet --depth 1 --branch "$TAG" "$REPO" "$SRC"
fi
HEAD="$(git -C "$SRC" rev-parse HEAD)"
[ "$HEAD" = "$COMMIT" ] || { echo "source is $HEAD, not $TAG ($COMMIT)" >&2; exit 1; }
[ -z "$(git -C "$SRC" status --porcelain)" ] || { echo "source checkout has changes" >&2; exit 1; }

say "building $TAG ($COMMIT) with Metal, static"
"$CMAKE" -S "$SRC" -B "$WORK/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_METAL=ON -DGGML_METAL_EMBED_LIBRARY=ON \
  -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF -DWHISPER_SDL2=OFF -DWHISPER_CURL=OFF >"$WORK/configure.log" 2>&1 || { tail -20 "$WORK/configure.log" >&2; exit 1; }
"$CMAKE" --build "$WORK/build" --config Release --target whisper-cli -j "$(sysctl -n hw.ncpu)" >"$WORK/build.log" 2>&1 || { tail -20 "$WORK/build.log" >&2; exit 1; }
BIN="$WORK/build/bin/whisper-cli"
"$BIN" --version 2>&1 | grep -q "whisper.cpp version: $VERSION" || { echo "the build does not report $VERSION" >&2; exit 1; }
if otool -L "$BIN" | grep -q "@rpath"; then echo "the build links shared libraries; expected one static binary" >&2; exit 1; fi

mkdir -p "$DEST/bin" "$HOME_DIR/models"
cp "$BIN" "$DEST/bin/whisper-cli.new" && mv -f "$DEST/bin/whisper-cli.new" "$DEST/bin/whisper-cli"
printf '{"version":"%s","tag":"%s","commit":"%s","cmake":"%s","built":"%s"}\n' "$VERSION" "$TAG" "$COMMIT" "$("$CMAKE" --version | head -1 | awk '{print $3}')" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$DEST/build.json"
say "installed $DEST/bin/whisper-cli ($("$DEST/bin/whisper-cli" --version 2>&1 | head -1))"

# Model: kept when it already matches; else copied from --model or downloaded, and checked before it is moved in.
TARGET="$HOME_DIR/models/$MODEL_FILE"
if [ -f "$TARGET" ] && [ "$(shasum -a 256 "$TARGET" | awk '{print $1}')" = "$MODEL_SHA" ]; then
  say "model already in place and matches"
else
  if [ -n "$MODEL" ]; then cp "$MODEL" "$TARGET.part"; else say "downloading $MODEL_FILE"; curl -fL --retry 3 -o "$TARGET.part" "$MODEL_URL"; fi
  [ "$(shasum -a 256 "$TARGET.part" | awk '{print $1}')" = "$MODEL_SHA" ] || { rm -f "$TARGET.part"; echo "the model does not match its sha256 pin" >&2; exit 1; }
  mv -f "$TARGET.part" "$TARGET"
  say "model in place: $TARGET"
fi
