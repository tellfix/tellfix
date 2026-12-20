import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tellfix/src/capture.dart';

Future<ui.Image> decode(Uint8List bytes) async {
  final codec = await ui.instantiateImageCodec(bytes);
  try {
    return (await codec.getNextFrame()).image;
  } finally {
    codec.dispose();
  }
}

void main() {
  testWidgets('only missing scopes request native fallback', (tester) async {
    expect(await Frames().capture(), isNull);
    await tester.pumpWidget(const TellfixScope(child: SizedBox.expand()));
    final failure = expectLater(Frames().capture(), throwsStateError);
    await tester.pumpWidget(const SizedBox.shrink());
    await failure;
  });

  testWidgets(
    'masks transformed bounds at device scale and leaves other pixels alone',
    (tester) async {
      tester.view.physicalSize = const Size(800, 600);
      addTearDown(tester.view.resetPhysicalSize);
      tester.view.devicePixelRatio = 2;
      addTearDown(tester.view.resetDevicePixelRatio);
      const secret = TellfixMask(child: SizedBox.square(dimension: 30));
      await tester.pumpWidget(
        TellfixScope(
          child: ColoredBox(
            color: const Color(0xffffffff),
            child: Stack(
              textDirection: TextDirection.ltr,
              children: [
                const Positioned(left: 20, top: 10, child: secret),
                Positioned(
                  left: 100,
                  top: 50,
                  child: Transform.translate(
                    offset: const Offset(25, 10),
                    child: secret,
                  ),
                ),
              ],
            ),
          ),
        ),
      );
      await tester.runAsync(() async {
        final future = Frames().capture();
        await tester.pump();
        final bytes = (await future)!;
        final image = await decode(bytes);
        expect(image.width, tester.view.physicalSize.width);
        final pixels = (await image.toByteData())!;
        int pixel(int x, int y) => pixels.getUint32((y * image.width + x) * 4);
        expect(pixel(45, 25), 0x000000ff);
        expect(pixel(300, 170), 0x000000ff);
        expect(pixel(215, 130), 0xffffffff);
        image.dispose();
      });
    },
  );

  test('retries large PNGs with reduced dimensions', () async {
    final recorder = ui.PictureRecorder();
    Canvas(recorder).drawColor(const Color(0xff00ffff), BlendMode.src);
    final picture = recorder.endRecording();
    final image = await picture.toImage(512, 512);
    picture.dispose();
    final bytes = await encodeFrame(image, [], 1, limit: 500);
    final reduced = await decode(bytes);
    expect(bytes.length, lessThanOrEqualTo(500));
    expect(reduced.width, lessThan(image.width));
    image.dispose();
    reduced.dispose();
  });
}
