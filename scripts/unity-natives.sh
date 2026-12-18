#!/usr/bin/env bash
# Builds the runtime (crates/loops-runtime) into the Unity package's Plugins.
#
#   scripts/unity-natives.sh macos        # universal; needs both Apple Rust targets
#   scripts/unity-natives.sh macos-host   # this Mac's processor only, for trying things out
#   scripts/unity-natives.sh ios
#   scripts/unity-natives.sh windows      # on Windows, in Git Bash
#   scripts/unity-natives.sh android      # needs ANDROID_NDK_HOME
#
# The libraries aren't in the repo: .github/workflows/unity-package.yml builds
# them all and packs them with the package.
set -euo pipefail
cd "$(dirname "$0")/.."
plugins=integrations/unity/Runtime/Plugins
target=${CARGO_TARGET_DIR:-target}

build() { cargo build --release --locked -p loops-runtime --lib --target "$1"; }

# Put a finished library in place in one step, so a failed build leaves the old one.
install_to() {
  mkdir -p "$(dirname "$2")"
  cp "$1" "$2.saving"
  mv "$2.saving" "$2"
}

macos() {
  local made=() t
  for t in "$@"; do
    build "$t"
    made+=("$target/$t/release/libloops_runtime.dylib")
  done
  local out=$target/libloops.dylib
  lipo -create "${made[@]}" -output "$out"
  # Found beside the game, wherever that is; then signed again, as changing it breaks the signature.
  install_name_tool -id @rpath/libloops.dylib "$out"
  codesign --force --sign - "$out"
  install_to "$out" "$plugins/macOS/libloops.dylib"
}

case ${1:-} in
  macos)
    export MACOSX_DEPLOYMENT_TARGET=11.0
    macos aarch64-apple-darwin x86_64-apple-darwin
    ;;
  macos-host)
    export MACOSX_DEPLOYMENT_TARGET=11.0
    macos "$(rustc -vV | sed -n 's/^host: //p')"
    ;;
  ios)
    export IPHONEOS_DEPLOYMENT_TARGET=13.0
    build aarch64-apple-ios
    install_to "$target/aarch64-apple-ios/release/libloops_runtime.a" "$plugins/iOS/libloops.a"
    ;;
  windows)
    # The C runtime goes inside, so players needn't install it.
    RUSTFLAGS="-C target-feature=+crt-static" build x86_64-pc-windows-msvc
    install_to "$target/x86_64-pc-windows-msvc/release/loops_runtime.dll" "$plugins/Windows/x86_64/loops.dll"
    ;;
  android)
    : "${ANDROID_NDK_HOME:?Set ANDROID_NDK_HOME to the Android NDK}"
    bin=$(echo "$ANDROID_NDK_HOME"/toolchains/llvm/prebuilt/*/bin)
    # Phones with 16 KB memory pages refuse libraries laid out for 4 KB ones.
    flags="-C link-arg=-Wl,-z,max-page-size=16384 -C link-arg=-Wl,-soname,libloops.so"
    CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=$bin/aarch64-linux-android23-clang RUSTFLAGS=$flags build aarch64-linux-android
    CARGO_TARGET_ARMV7_LINUX_ANDROIDEABI_LINKER=$bin/armv7a-linux-androideabi23-clang RUSTFLAGS=$flags build armv7-linux-androideabi
    install_to "$target/aarch64-linux-android/release/libloops_runtime.so" "$plugins/Android/arm64-v8a/libloops.so"
    install_to "$target/armv7-linux-androideabi/release/libloops_runtime.so" "$plugins/Android/armeabi-v7a/libloops.so"
    ;;
  *)
    sed -n '2,12s/^# \{0,1\}//p' "$0"
    exit 1
    ;;
esac
