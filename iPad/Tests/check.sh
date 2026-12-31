#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
temp="$(mktemp -d)"
trap 'rm -f "$temp/check" "$temp/mobile" "$temp/team"; rmdir "$temp"' EXIT
xcrun --sdk macosx swiftc App/CloudProfile.swift App/LinkedProfile.swift App/Server.swift App/Pairing.swift Tests/main.swift -o "$temp/check"
"$temp/check"
xcrun --sdk macosx swiftc App/CloudProfile.swift App/Server.swift App/Pairing.swift App/MobileSignal.swift Tests/MobileChecks.swift -o "$temp/mobile"
"$temp/mobile"
xcrun --sdk macosx swiftc App/TeamEndpoint.swift Tests/TeamEndpointChecks.swift -o "$temp/team"
"$temp/team"
