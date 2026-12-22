import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:tellfix/tellfix.dart';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('consent crosses the native bridge and survives restart', (
    tester,
  ) async {
    const endpoint = 'http://127.0.0.1:18787/ingest';
    final key = 'pk_test_${DateTime.now().microsecondsSinceEpoch}';
    Future<void> start() => Tellfix.start(
      projectKey: key,
      endpoint: endpoint,
      trigger: TellfixTrigger.manual,
      optIn: true,
      captureErrors: false,
    );
    addTearDown(Tellfix.stop);
    await start();
    expect(await Tellfix.isEnabled(), isFalse);
    expect(await Tellfix.handleUri(Uri.parse('demo://app?tellfix=on')), isTrue);
    await Tellfix.stop();
    await start();
    expect(await Tellfix.isEnabled(), isTrue);
    await Tellfix.disable();
    expect(await Tellfix.isEnabled(), isFalse);
  });
}
