#!/usr/bin/env bash
# Archives the production iPhone app and exports it, signed by Adrian's team, from a checkout with
# its dependencies installed. fork-ios-ipa.yml runs it on GitHub's Macs, and `t3-fork-main.py ship
# --on-mac` on his MacBook. The signing identities must be in unlocked keychains.
#
# VERSION       release version, such as 0.1.7-akelly-0001
# BUILD         build number, which `xcrun devicectl device info apps` reports for a phone
# METHOD        release-testing for an ad hoc IPA, app-store-connect for TestFlight
# DESTINATION   export to write the IPA to $WORK/export, upload to send it to App Store Connect
# WORK          folder for the archive and export
# APPLE_API_KEY_PATH, APPLE_API_KEY_ID, APPLE_API_ISSUER   App Store Connect API key, which lets
#               Xcode fetch provisioning profiles
set -euo pipefail
: "$VERSION" "$BUILD" "$METHOD" "$DESTINATION" "$WORK" "$APPLE_API_KEY_PATH" "$APPLE_API_KEY_ID" "$APPLE_API_ISSUER"

# T3 Connect's public values, as in fork-release.yml. Without them the app never loads its
# T3 Connect sign-in, so no environment connects.
export T3CODE_CLERK_PUBLISHABLE_KEY=pk_live_Y2xlcmsudDMuY29kZXMk
export T3CODE_CLERK_JWT_TEMPLATE=t3-relay
export T3CODE_RELAY_URL=https://relay.t3.codes
export APP_VARIANT=production
export T3CODE_IOS_SIGNING=personal
export T3CODE_IOS_BUNDLE_ID=com.akelly.t3code
export T3CODE_IOS_TEAM_ID=T3TBGN4UX7
export EXPO_NO_GIT_STATUS=1
# No upstream OTA update matches this build's native project, so skip both the update
# checks and the fingerprint that names its runtime.
export T3CODE_MOBILE_UPDATES_ENABLED=0
export MOBILE_VERSION_POLICY=appVersion
# The app's About screen shows it.
export T3CODE_RELEASE_VERSION="$VERSION"

cd "$(dirname "$0")/../../apps/mobile"
./node_modules/.bin/expo prebuild --clean --platform ios --no-install
cd ios
# Pods compile host stubs with a bare clang; point it at Xcode's SDK.
SDKROOT="$(xcrun --sdk macosx --show-sdk-path)" pod install

workspace=$(ls -d *.xcworkspace)
scheme=${workspace%.xcworkspace}
# Generated extension plists take their build number from Xcode's build setting.
for target in "$scheme" ExpoWidgetsTarget expo-sharing-extension; do
  /usr/libexec/PlistBuddy -c 'Set :CFBundleVersion $(CURRENT_PROJECT_VERSION)' "$target/Info.plist"
done
echo "export NODE_BINARY=$(command -v node)" > .xcode.env.local

# Xcode signs the archive with the development identity and the export with the distribution one.
signing=(-allowProvisioningUpdates -authenticationKeyPath "$APPLE_API_KEY_PATH"
  -authenticationKeyID "$APPLE_API_KEY_ID" -authenticationKeyIssuerID "$APPLE_API_ISSUER")
xcodebuild -workspace "$workspace" -scheme "$scheme" -configuration Release \
  -destination generic/platform=iOS -archivePath "$WORK/T3Code.xcarchive" "${signing[@]}" \
  CODE_SIGN_STYLE=Automatic DEVELOPMENT_TEAM="$T3CODE_IOS_TEAM_ID" COMPILATION_CACHE_ENABLE_CACHING=YES \
  CURRENT_PROJECT_VERSION="$BUILD" archive

options="$WORK/options.plist"
plutil -create xml1 "$options"
plutil -insert method -string "$METHOD" "$options"
plutil -insert destination -string "$DESTINATION" "$options"
plutil -insert manageAppVersionAndBuildNumber -bool false "$options"
plutil -insert teamID -string "$T3CODE_IOS_TEAM_ID" "$options"
plutil -insert signingStyle -string automatic "$options"
# Homebrew's rsync, when first on PATH, breaks the export.
PATH="/usr/bin:$PATH" xcodebuild -exportArchive -archivePath "$WORK/T3Code.xcarchive" -exportPath "$WORK/export" \
  -exportOptionsPlist "$options" "${signing[@]}"
