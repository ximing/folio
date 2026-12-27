#!/usr/bin/env bash
# Rebuild the native icon sets from the two web SVGs with rsvg-convert (librsvg).
set -euo pipefail
cd "$(dirname "$0")/.."
web=apps/web/public
mobile=apps/mobile/assets

# Use the full tile where the OS supplies the corner mask.
render_square_icon() {
  echo '#icon { clip-path: none }' | rsvg-convert -s /dev/stdin -w "$1" "$web/folio.svg" -o "$2"
}
render_square_icon 1024 "$mobile/icon.png"
cp "$mobile/icon.png" apps/harmony/AppScope/resources/base/media/logo.png
render_square_icon 180 "$web/apple-touch-icon.png"
rsvg-convert -w 384 "$web/folio.svg" -o apps/harmony/entry/src/main/resources/base/media/start_icon.png

# The 108 dp adaptive canvas has a 66 dp safe circle. Keep the book corners inside it.
render_inset_icon() {
  local offset=$(( (1024 - $1) / 2 ))
  rsvg-convert -w "$1" --page-width 1024 --page-height 1024 --left "$offset" --top "$offset" "${@:2}"
}
echo '#icon { clip-path: none } #book { display: none }' |
  rsvg-convert -s /dev/stdin -w 1024 "$web/folio.svg" -o "$mobile/adaptive-background.png"
echo '#background { display: none }' |
  render_inset_icon 688 -s /dev/stdin "$web/folio.svg" -o "$mobile/adaptive-icon.png"
echo 'rect { display: none } path, circle { fill: white }' |
  render_inset_icon 608 -s /dev/stdin "$web/favicon.svg" -o "$mobile/monochrome-icon.png"
render_inset_icon 608 "$web/folio.svg" -o "$mobile/splash-icon.png"
