import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tellfix/src/messages.g.dart';
import 'package:tellfix/tellfix.dart';

class Host extends Fake implements TellfixHost {
  final calls = <Object?>[];

  @override
  Future<void> start(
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
  ) async {
    calls.add([
      projectKey,
      endpoint,
      trigger,
      optIn,
      voiceNotes,
      runtime,
      trail,
      crashContext,
      crashPrompt,
      replaySeconds,
    ]);
  }

  @override
  Future<void> interaction(double x, double y, String? direction) async =>
      calls.add([x, y, direction]);
  @override
  Future<void> stop() async {}
  @override
  Future<void> identify(TellfixIdentity? identity) async =>
      calls.add(identity?.id);
  @override
  Future<void> setFields(List<Field> fields) async {
    final field = fields.single;
    calls.add([field.label, field.value, field.type, field.highlight]);
  }

  @override
  Future<void> log(String message, TellfixLogLevel level) async =>
      calls.add([message, level]);
  @override
  Future<void> setScreen(String? screen) async => calls.add(screen);
  @override
  Future<void> open(TellfixKind? kind) async => calls.add(kind);
  @override
  Future<void> enable() async => calls.add(true);
  @override
  Future<void> disable() async => calls.add(false);
  @override
  Future<bool> isEnabled() async => calls.last as bool;
  @override
  Future<bool> handleUri(String uri) async {
    calls.add(uri);
    return true;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Host host;
  setUp(() => Tellfix.host = host = Host());
  tearDown(Tellfix.stop);

  test(
    'forwards startup, identity, fields, logs, triggers and consent',
    () async {
      await Tellfix.start(
        projectKey: 'pk_test',
        endpoint: 'http://localhost/ingest',
        trigger: TellfixTrigger.button,
        optIn: true,
        voiceNotes: false,
        trail: true,
        crashContext: true,
        replaySeconds: 45,
        captureErrors: false,
      );
      await Tellfix.identify(TellfixIdentity(id: '42'));
      await Tellfix.identify(null);
      await Tellfix.setFields(const [
        TellfixField(
          'Plan',
          'Pro',
          type: TellfixFieldType.text,
          highlight: true,
        ),
      ]);
      await Tellfix.log('Entered', level: TellfixLogLevel.info);
      await Tellfix.open();
      await Tellfix.open(TellfixKind.bug);
      await Tellfix.enable();
      expect(await Tellfix.isEnabled(), isTrue);
      await Tellfix.disable();
      expect(await Tellfix.isEnabled(), isFalse);
      expect(host.calls, [
        [
          'pk_test',
          'http://localhost/ingest',
          TellfixTrigger.button,
          true,
          false,
          matches(r'Flutter/\S+ Dart/\d+\.'),
          true,
          true,
          false,
          45,
        ],
        '42',
        null,
        ['Plan', 'Pro', TellfixFieldType.text, true],
        ['Entered', TellfixLogLevel.info],
        null,
        TellfixKind.bug,
        true,
        false,
      ]);
    },
  );

  test('passes only an unambiguous consent choice to native storage', () async {
    for (final query in [
      'other=on',
      'tellfix=true',
      'tellfix=on&tellfix=off',
    ]) {
      expect(await Tellfix.handleUri(Uri.parse('demo://app?$query')), isFalse);
    }
    for (final choice in ['on', 'off']) {
      expect(
        await Tellfix.handleUri(
          Uri.parse('demo://app?secret=x&tellfix=$choice'),
        ),
        isTrue,
      );
    }
    expect(host.calls, ['?tellfix=on', '?tellfix=off']);
  });

  test(
    'chains both handlers once across restarts and respects later handlers',
    () async {
      final dispatcher = PlatformDispatcher.instance;
      final flutter = FlutterError.onError;
      final dart = dispatcher.onError;
      final errors = <Object>[];
      void onFlutter(FlutterErrorDetails details) =>
          errors.add(details.exception);
      bool onDart(Object error, StackTrace stack) {
        errors.add(error);
        return true;
      }

      try {
        FlutterError.onError = onFlutter;
        dispatcher.onError = onDart;
        await Tellfix.start(projectKey: 'pk_test');
        await Tellfix.start(projectKey: 'pk_test');
        host.calls.clear();
        FlutterError.onError!(FlutterErrorDetails(exception: 'framework'));
        expect(dispatcher.onError!('isolate', StackTrace.empty), isTrue);
        expect(errors, ['framework', 'isolate']);
        expect(host.calls, [
          ['framework\n', TellfixLogLevel.error],
          ['isolate\n', TellfixLogLevel.error],
        ]);
        void replacement(FlutterErrorDetails details) {}
        FlutterError.onError = replacement;
        await Tellfix.stop();
        expect(FlutterError.onError, replacement);
        expect(dispatcher.onError, onDart);
      } finally {
        FlutterError.onError = flutter;
        dispatcher.onError = dart;
      }
    },
  );

  test(
    'turning off collection restores handlers and preserves unhandled errors',
    () async {
      final dispatcher = PlatformDispatcher.instance;
      final previousDart = dispatcher.onError;
      final previousFlutter = FlutterError.onError;
      try {
        dispatcher.onError = null;
        await Tellfix.start(projectKey: 'pk_test');
        expect(dispatcher.onError!('uncaught', StackTrace.empty), isFalse);
        await Tellfix.start(projectKey: 'pk_test', captureErrors: false);
        expect(dispatcher.onError, isNull);
        expect(FlutterError.onError, previousFlutter);
      } finally {
        dispatcher.onError = previousDart;
      }
    },
  );

  test('an app that awaits start still launches when it fails', () async {
    final flutter = FlutterError.onError;
    // No native side answers this host.
    Tellfix.host = TellfixHost();
    await Tellfix.start(projectKey: 'pk_test');
    expect(FlutterError.onError, flutter);
    Tellfix.host = host;
    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;
    try {
      await Tellfix.start(projectKey: 'pk_test');
    } finally {
      debugDefaultTargetPlatformOverride = null;
    }
    expect(host.calls, isEmpty);
  });

  test('ignores a badly encoded link', () async {
    final link = Uri.parse('demo://app?q=%E0%A4&tellfix=on');
    expect(await Tellfix.handleUri(link), isFalse);
    expect(host.calls, isEmpty);
  });

  testWidgets('navigation works without a native side', (tester) async {
    Tellfix.host = TellfixHost();
    await tester.pumpWidget(
      MaterialApp(
        navigatorObservers: [TellfixNavigatorObserver()],
        home: const Text('home'),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('home'), findsOneWidget);
    Tellfix.host = host;
  });

  testWidgets('a dialog keeps the name of the page under it', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        navigatorObservers: [TellfixNavigatorObserver()],
        initialRoute: '/checkout',
        routes: {
          '/': (_) => const Text('root'),
          '/checkout': (_) => const Text('checkout'),
        },
      ),
    );
    showDialog<void>(
      context: tester.element(find.text('checkout')),
      builder: (_) => const Text('dialog'),
    );
    await tester.pumpAndSettle();
    expect(host.calls.last, '/checkout');
  });

  testWidgets(
    'tracks the top route including a pop without private query data',
    (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          navigatorObservers: [TellfixNavigatorObserver()],
          home: const Text('home'),
          onGenerateRoute: (settings) => MaterialPageRoute<void>(
            settings: settings,
            builder: (_) => const Text('checkout'),
          ),
        ),
      );
      final navigator = tester.state<NavigatorState>(find.byType(Navigator));
      navigator.pushNamed('/checkout?id=123');
      await tester.pumpAndSettle();
      navigator.pop();
      await tester.pumpAndSettle();
      expect(host.calls, ['/', '/checkout', '/']);
    },
  );
}
