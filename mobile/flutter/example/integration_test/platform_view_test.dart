import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
// Exercise the same frame provider used by Pigeon.
// ignore: implementation_imports
import 'package:tellfix/src/capture.dart';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();
  testWidgets('hybrid Android platform views are absent from the Flutter PNG', (
    tester,
  ) async {
    var ready = false;
    await tester.pumpWidget(
      TellfixScope(
        child: ColoredBox(
          color: const Color(0xffffffff),
          child: Center(
            child: SizedBox.square(
              dimension: 80,
              child: PlatformViewLink(
                viewType: 'demo/green',
                surfaceFactory: (_, controller) => AndroidViewSurface(
                  controller: controller as AndroidViewController,
                  hitTestBehavior: PlatformViewHitTestBehavior.opaque,
                  gestureRecognizers: const {},
                ),
                onCreatePlatformView: (params) =>
                    PlatformViewsService.initExpensiveAndroidView(
                        id: params.id,
                        viewType: params.viewType,
                        layoutDirection: TextDirection.ltr,
                      )
                      ..addOnPlatformViewCreatedListener((id) {
                        ready = true;
                        params.onPlatformViewCreated(id);
                      })
                      ..create(),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    for (var i = 0; !ready && i < 50; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(ready, isTrue);
    await tester.pumpAndSettle();
    final capture = Frames().capture();
    await tester.pump();
    final codec = await ui.instantiateImageCodec((await capture)!);
    final image = (await codec.getNextFrame()).image;
    final pixels = (await image.toByteData())!;
    final middle = (image.height ~/ 2 * image.width + image.width ~/ 2) * 4;
    expect(pixels.getUint32(middle), isNot(0x00ff00ff));
    expect(pixels.getUint32(0), 0xffffffff);
    image.dispose();
    codec.dispose();
  }, skip: !Platform.isAndroid);
}
