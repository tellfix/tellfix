import 'package:flutter_test/flutter_test.dart';
import 'package:tellfix/tellfix.dart';
import 'package:tellfix_example/main.dart';

void main() {
  testWidgets(
    'checkout masks the customer field and offers both report kinds',
    (tester) async {
      final app = Demo();
      addTearDown(app.router.dispose);
      await tester.pumpWidget(TellfixScope(child: app));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Go to checkout'));
      await tester.pumpAndSettle();
      expect(find.byType(TellfixMask), findsOneWidget);
      expect(find.text('Report a bug'), findsOneWidget);
      expect(find.text('Suggest a feature'), findsOneWidget);
    },
  );
}
