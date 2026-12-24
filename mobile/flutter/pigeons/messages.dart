import 'package:pigeon/pigeon.dart';

@ConfigurePigeon(
  PigeonOptions(
    dartOut: 'lib/src/messages.g.dart',
    kotlinOut: 'android/src/main/kotlin/app/tellfix/flutter/Messages.g.kt',
    kotlinOptions: KotlinOptions(package: 'app.tellfix.flutter'),
    swiftOut: 'ios/tellfix/Sources/tellfix/Messages.g.swift',
  ),
)
enum TellfixTrigger { shake, button, manual }

enum TellfixKind { bug, feature }

enum TellfixLogLevel { debug, info, warning, error }

enum TellfixFieldType { text, email, phone, url, id }

class TellfixIdentity {
  String? id;
  String? email;
  String? name;
  String? phone;
}

class Field {
  late String label;
  late String value;
  TellfixFieldType? type;
  bool? highlight;
}

@HostApi()
abstract class TellfixHost {
  void start(
    String projectKey,
    String? endpoint,
    TellfixTrigger trigger,
    bool optIn,
    bool voiceNotes,
    String runtime,
    bool trail,
    bool crashContext,
    bool crashPrompt,
    int replaySeconds,
  );
  void interaction(double x, double y, String? direction);
  void stop();
  void identify(TellfixIdentity? identity);
  void setFields(List<Field> fields);
  void setScreen(String? screen);
  void log(String message, TellfixLogLevel level);
  void clearLogs();
  void open(TellfixKind? kind);
  void dismiss();
  void enable();
  void disable();
  bool isEnabled();
  bool handleUri(String uri);
}

@FlutterApi()
abstract class TellfixFrames {
  @async
  Uint8List? capture();
}
