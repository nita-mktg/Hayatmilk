#!/usr/bin/env bash
# Construit la version de test pour GitHub Pages (https://nita-mktg.github.io/Hayatmilk/) et la publie
# sur la branche gh-pages. Les variables VITE_* (publiques) sont lues dans netlify.toml.
set -euo pipefail
cd "$(dirname "$0")/.."
eval "$(python3 -c '
import tomllib
e = tomllib.load(open("netlify.toml", "rb"))["build"]["environment"]
for k, v in e.items():
    if k.startswith("VITE_"): print(f"export {k}={v!r}")
')"
out=$(mktemp -d)
KW_BASE=/Hayatmilk/ npx vite build --outDir "$out" --emptyOutDir
cp "$out/index.html" "$out/404.html"   # application monopage : les adresses directes servent index.html
touch "$out/.nojekyll"
src=$(git rev-parse --short HEAD)
cd "$out"
git init -q -b gh-pages
git add -A
git -c user.name="$(git -C "$OLDPWD" config user.name)" -c user.email="$(git -C "$OLDPWD" config user.email)" \
  commit -q -m "Publication GitHub Pages depuis $src"
git push -f "$(git -C "$OLDPWD" remote get-url origin)" gh-pages:gh-pages
