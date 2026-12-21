#!/bin/sh
set -eu
cd "$(dirname "$0")"
if command -v python3 >/dev/null 2>&1 && python3 -c 'import sys;sys.exit(sys.version_info < (3,9))'; then
    exec python3 reader.py --open
fi
echo '完整原文需要 Python 3.9 或更高版本。正在打开离线索引。'
open index.html
