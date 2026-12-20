import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart' show FlutterVersion;
import 'package:flutter/widgets.dart';

import 'src/capture.dart';
import 'src/messages.g.dart';

export 'src/capture.dart' show TellfixMask, TellfixScope;
export 'src/messages.g.dart'
    show
        TellfixIdentity,
        TellfixFieldType,
        TellfixKind,
        TellfixLogLevel,
        TellfixTrigger;

class TellfixField {
  const TellfixField(this.label, this.value, {this.type, this.highlight});

  final String label;
  final String value;
  final TellfixFieldType? type;
  final bool? highlight;
}

/// One client per application. Start before mounting the navigator.
abstract final class Tellfix {
  @visibleForTesting
  static TellfixHost host = TellfixHost();

  static Future<void> start({
    required String projectKey,
    TellfixTrigger trigger = TellfixTrigger.shake,
    String? endpoint,
    bool optIn = false,
    bool voiceNotes = true,
    bool captureErrors = true,
  }) async {
    WidgetsFlutterBinding.ensureInitialized();
    TellfixFrames.setUp(Frames());
    const flutter = FlutterVersion.version ?? 'unknown';
    const dart = FlutterVersion.dartVersion ?? 'unknown';
    await host.start(
      projectKey,
      endpoint,
      trigger,
      optIn,
      voiceNotes,
      'Flutter/$flutter Dart/$dart',
    );
    _restoreErrors();
    if (captureErrors) _captureErrors();
  }

  static Future<void> stop() {
    _restoreErrors();
    TellfixFrames.setUp(null);
    return host.stop();
  }

  static Future<void> identify(TellfixIdentity? identity) =>
      host.identify(identity);
  static Future<void> setFields(List<TellfixField> fields) => host.setFields([
    for (final field in fields)
      Field(
        label: field.label,
        value: field.value,
        type: field.type,
        highlight: field.highlight,
      ),
  ]);
  static Future<void> setScreen(String? name) => host.setScreen(name);
  static Future<void> log(
    String message, {
    TellfixLogLevel level = TellfixLogLevel.error,
  }) => host.log(message, level);
  static Future<void> clearLogs() => host.clearLogs();
  static Future<void> open([TellfixKind? kind]) => host.open(kind);
  static Future<void> dismiss() => host.dismiss();
  static Future<void> enable() => host.enable();
  static Future<void> disable() => host.disable();
  static Future<bool> isEnabled() => host.isEnabled();

  /// Pass only trusted links. Native consent storage is scoped to the project.
  static Future<bool> handleUri(Uri uri) async {
    final choices = uri.queryParametersAll['tellfix'];
    if (choices == null ||
        choices.length != 1 ||
        !const {'on', 'off'}.contains(choices.single)) {
      return false;
    }
    return host.handleUri(
      Uri(queryParameters: {'tellfix': choices.single}).toString(),
    );
  }

  static VoidCallback? _restore;
  static void _restoreErrors() {
    _restore?.call();
    _restore = null;
  }

  static void _captureErrors() {
    final dispatcher = PlatformDispatcher.instance;
    final previousFlutter = FlutterError.onError;
    final previousDart = dispatcher.onError;
    var active = true;

    // Logging failures must never recurse through the dispatcher.
    Future<void> record(Object error, StackTrace? stack) async {
      if (!active) return;
      try {
        await log('$error\n${stack ?? ''}');
      } catch (_) {
        // The engine may already be detaching.
      }
    }

    void flutterError(FlutterErrorDetails details) {
      unawaited(record(details.exception, details.stack));
      previousFlutter?.call(details);
    }

    bool dartError(Object error, StackTrace stack) {
      unawaited(record(error, stack));
      return previousDart?.call(error, stack) ?? false;
    }

    FlutterError.onError = flutterError;
    dispatcher.onError = dartError;
    _restore = () {
      active = false;
      if (FlutterError.onError == flutterError) {
        FlutterError.onError = previousFlutter;
      }
      if (dispatcher.onError == dartError) dispatcher.onError = previousDart;
    };
  }
}

/// Reports the current named route, excluding arguments and query parameters.
class TellfixNavigatorObserver extends NavigatorObserver {
  @override
  void didChangeTop(Route<dynamic> topRoute, Route<dynamic>? previousTopRoute) {
    final name = topRoute.settings.name;
    unawaited(Tellfix.setScreen(name?.split(RegExp(r'[?#]')).first));
  }
}
