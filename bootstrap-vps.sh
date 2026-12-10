#!/bin/sh
set -eu

source_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
runtime=/opt/forza-node22
node_base=https://nodejs.org/dist/latest-v22.x

if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 18)' 2>/dev/null; then
  if [ ! -x "$runtime/bin/node" ]; then
    [ ! -e "$runtime" ] || { printf '%s\n' 'The intended runtime directory already exists.' >&2; exit 1; }
    stage=$(mktemp -d /opt/.forza-node22.XXXXXX)
    archive="$stage/download"
    install -d -m 0755 "$archive" "$stage/runtime"
    curl --proto '=https' --max-time 30 --fail --silent --show-error --location "$node_base/SHASUMS256.txt" -o "$archive/SHASUMS256.txt"
    awk '/^[0-9a-f]+  node-v22\.[0-9]+\.[0-9]+-linux-x64\.tar\.xz$/ {print}' "$archive/SHASUMS256.txt" > "$archive/node.sha256"
    [ "$(wc -l < "$archive/node.sha256")" -eq 1 ]
    filename=$(awk '{print $2}' "$archive/node.sha256")
    curl --proto '=https' --max-time 120 --fail --silent --show-error --location "$node_base/$filename" -o "$archive/$filename"
    (cd "$archive" && sha256sum --strict -c node.sha256)
    tar -xJf "$archive/$filename" -C "$stage/runtime" --strip-components=1 --no-same-owner
    "$stage/runtime/bin/node" --version
    mv -T "$stage/runtime" "$runtime"
    rm -f -- "$archive/SHASUMS256.txt" "$archive/node.sha256" "$archive/$filename"
    rmdir "$archive" "$stage"
  fi
  PATH="$runtime/bin:$PATH"
  export PATH
fi

exec sh "$source_dir/install-vps.sh" "$source_dir"
