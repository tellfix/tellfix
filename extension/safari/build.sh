#!/bin/sh
# Run after scripts/build.ts. Leave each generated project intact so a
# subsequent build can't overwrite signing changes made in Xcode.
set -eu
cd "$(dirname "$0")/.."
out=$(cd "${TELLFIX_EXTENSION_OUT:-dist}" && pwd)
work=$(mktemp -d "$out/apple.XXXXXX")
project="$work/Tellfix"
echo "Generating $project/Tellfix.xcodeproj"

# The archive must unpack directly to the same web extension.
unzip -q "$out/safari.zip" -d "$work/unpacked"
diff -r "$out/safari" "$work/unpacked"

# The packager exits successfully even for unsupported manifest keys.
# Older Xcodes call it safari-web-extension-converter.
packager=safari-web-extension-packager
xcrun --find "$packager" >/dev/null 2>&1 || packager=safari-web-extension-converter
if ! xcrun "$packager" "$out/safari" \
  --project-location "$work" --app-name Tellfix --bundle-identifier app.tellfix.safari \
  --swift --copy-resources --no-open --no-prompt >"$work/compatibility.log" 2>&1; then
  cat "$work/compatibility.log" >&2
  exit 1
fi
cat "$work/compatibility.log"
if grep -Ei 'warning:|error:' "$work/compatibility.log" >/dev/null; then
  echo "Resolve Safari compatibility warnings before packaging." >&2
  exit 1
fi

# Keep Apple's storyboards, asset catalogs and extension targets. Both
# storyboards connect their webView outlet to this shared setup controller.
app="$project/Shared (App)"
cp safari/ViewController.swift "$app/ViewController.swift"
cp safari/Main.html "$app/Resources/Base.lproj/Main.html"
cp safari/Style.css "$app/Resources/Style.css"

version=$(node -p 'require("./package.json").version')
products="$work/DerivedData/Build/Products"
for platform in macOS iOS; do
  xcodebuild -quiet -project "$project/Tellfix.xcodeproj" -scheme "Tellfix ($platform)" \
    -configuration Release -destination "generic/platform=$platform" -derivedDataPath "$work/DerivedData" \
    CODE_SIGNING_ALLOWED=NO MACOSX_DEPLOYMENT_TARGET=14.0 IPHONEOS_DEPLOYMENT_TARGET=17.0 \
    MARKETING_VERSION="$version" build

  # Verify the shipped bundles, including resources copied by Xcode.
  if [ "$platform" = macOS ]; then
    bundle="$products/Release/Tellfix.app/Contents"
    resources="$bundle/Resources"
    extension="$bundle/PlugIns/Tellfix Extension.appex/Contents/Resources"
  else
    bundle="$products/Release-iphoneos/Tellfix.app"
    resources="$bundle"
    extension="$bundle/PlugIns/Tellfix Extension.appex"
  fi
  # Xcode re-encodes the app icon as CgBI for iOS.
  test -s "$resources/Icon.png"
  cmp safari/Main.html "$resources/Base.lproj/Main.html"
  cmp safari/Style.css "$resources/Style.css"
  for file in manifest.json background.js content.js popup.html popup.css popup.js widget-ext.js icons/*.png; do
    cmp "$out/safari/$file" "$extension/$file"
  done
  echo "Verified unsigned $platform app and extension in $bundle"
done
