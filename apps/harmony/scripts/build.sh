#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -n "${HARMONY_CLI_HOME:-}" ]]; then
  : "${JAVA_HOME:?Set JAVA_HOME to a JDK 17 installation}"
  export DEVECO_SDK_HOME="${DEVECO_SDK_HOME:-$HARMONY_CLI_HOME/sdk}"
  export PATH="$HARMONY_CLI_HOME/bin:$HARMONY_CLI_HOME/tool/node/bin:$JAVA_HOME/bin:$PATH"
  hvigor="$HARMONY_CLI_HOME/bin/hvigorw"
else
  IDE="${DEVECO_HOME:-/Applications/DevEco-Studio.app/Contents}"
  export DEVECO_SDK_HOME="${DEVECO_SDK_HOME:-$IDE/sdk}"
  export JAVA_HOME="$IDE/jbr/Contents/Home"
  export PATH="$IDE/tools/node/bin:$IDE/tools/ohpm/bin:$JAVA_HOME/bin:$PATH"
  hvigor="$IDE/tools/hvigor/bin/hvigorw"
fi
case "${BUILD_TARGET:-hap}" in
  hap) task=(--mode module -p module=entry@default assembleHap) ;;
  app) task=(--mode project assembleApp) ;;
  *) echo "BUILD_TARGET must be hap or app" >&2; exit 1 ;;
esac
"$hvigor" "${task[@]}" -p product=default -p buildMode="${BUILD_MODE:-debug}" --no-daemon "$@"
