import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:tellfix/tellfix.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Tellfix.start(
    trail: true,
    replaySeconds: 30,
    projectKey: 'pk_demo',
    endpoint: 'http://127.0.0.1:18787/ingest',
    trigger: TellfixTrigger.button,
  );
  await Tellfix.identify(TellfixIdentity(id: 'demo'));
  await Tellfix.setFields(const [TellfixField('Plan', 'Pro', highlight: true)]);
  runApp(TellfixScope(child: Demo()));
}

class Demo extends StatelessWidget {
  Demo({super.key});

  final router = GoRouter(
    observers: [TellfixNavigatorObserver()],
    routes: [
      GoRoute(
        path: '/',
        name: 'Home',
        builder: (context, state) => Scaffold(
          appBar: AppBar(title: const Text('Tellfix demo')),
          body: Center(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Text('Reports go to a local test server.'),
                FilledButton(
                  onPressed: () {
                    Tellfix.log(
                      'Entered checkout',
                      level: TellfixLogLevel.info,
                    );
                    context.pushNamed('Checkout');
                  },
                  child: const Text('Go to checkout'),
                ),
                TextButton(
                  onPressed: () => Tellfix.open(),
                  child: const Text('Send feedback'),
                ),
              ],
            ),
          ),
        ),
      ),
      GoRoute(
        path: '/checkout',
        name: 'Checkout',
        builder: (context, state) => Scaffold(
          appBar: AppBar(title: const Text('Checkout')),
          body: ListView(
            padding: const EdgeInsets.all(24),
            children: [
              const Text('Order #108'),
              const TellfixMask(
                child: TextField(
                  decoration: InputDecoration(
                    labelText: 'Private customer details (demo only)',
                  ),
                ),
              ),
              const SizedBox(height: 24),
              FilledButton(
                onPressed: () => Tellfix.open(TellfixKind.bug),
                child: const Text('Report a bug'),
              ),
              TextButton(
                onPressed: () => Tellfix.open(TellfixKind.feature),
                child: const Text('Suggest a feature'),
              ),
            ],
          ),
        ),
      ),
    ],
  );

  @override
  Widget build(BuildContext context) =>
      MaterialApp.router(routerConfig: router);
}
