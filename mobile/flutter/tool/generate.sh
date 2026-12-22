#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
dart run pigeon --input pigeons/messages.dart
dart format lib/src/messages.g.dart
# Pigeon emits trailing spaces in both native bindings.
perl -pi -e 's/[ \t]+$//' android/src/main/kotlin/app/tellfix/flutter/Messages.g.kt ios/tellfix/Sources/tellfix/Messages.g.swift
