#!/bin/sh
# Builds andq.ocmod.zip — the file you upload in OpenCart: Extensions → Installer.
set -e
cd "$(dirname "$0")/andq"
rm -f ../andq.ocmod.zip
zip -qr ../andq.ocmod.zip install.json admin catalog system
echo "Built $(cd .. && pwd)/andq.ocmod.zip"
