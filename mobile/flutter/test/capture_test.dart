import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart' show PlatformViewHitTestBehavior;
import 'package:flutter/services.dart' show PlatformViewController;
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:tellfix/src/capture.dart';

Future<ui.Image> decode(Uint8List bytes) async {
  final codec = await ui.instantiateImageCodec(bytes);
  try {
    return (await codec.getNextFrame()).image;
  } finally {
    codec.dispose();
  }
}

const secret = Color(0xffff0000);

Widget masked({double width = 300, double height = 150}) => TellfixMask(
  child: SizedBox(
    width: width,
    height: height,
    child: const ColoredBox(color: secret),
  ),
);

Widget app(Widget body, {PreferredSizeWidget? bar}) => TellfixScope(
  child: MaterialApp(
    debugShowCheckedModeBanner: false,
    home: Scaffold(appBar: bar, body: body),
  ),
);

/// Counts uncovered secret pixels and black ones.
Future<({int leaked, int black})> scan(WidgetTester tester) async {
  var leaked = 0;
  var black = 0;
  await tester.runAsync(() async {
    final future = Frames().capture();
    await tester.pump();
    final image = await decode((await future)!);
    final pixels = (await image.toByteData())!;
    for (var at = 0; at < pixels.lengthInBytes; at += 4) {
      final color = pixels.getUint32(at);
      if (color == 0xff0000ff) leaked++;
      if (color == 0x000000ff) black++;
    }
    image.dispose();
  });
  return (leaked: leaked, black: black);
}

class _NativeView extends PlatformViewController {
  @override
  int get viewId => 1;
  @override
  Future<void> clearFocus() async {}
  @override
  Future<void> dispatchPointerEvent(PointerEvent event) async {}
  @override
  Future<void> dispose() async {}
}

void main() {
  testWidgets('leaves out masks on a covered page and a hidden tab', (
    tester,
  ) async {
    await tester.pumpWidget(app(masked()));
    expect((await scan(tester)).black, greaterThan(0));
    final navigator = tester.state<NavigatorState>(find.byType(Navigator));
    navigator.push(
      MaterialPageRoute<void>(builder: (_) => const Scaffold(body: SizedBox())),
    );
    await tester.pumpAndSettle();
    expect(await scan(tester), (leaked: 0, black: 0));
    navigator.pop();
    await tester.pumpAndSettle();

    await tester.pumpWidget(
      app(IndexedStack(index: 1, children: [masked(), const SizedBox()])),
    );
    expect(await scan(tester), (leaked: 0, black: 0));
    await tester.pumpWidget(
      app(IndexedStack(index: 0, children: [masked(), const SizedBox()])),
    );
    final shown = await scan(tester);
    expect(shown.leaked, 0);
    expect(shown.black, greaterThan(0));
  });

  testWidgets('a mask scrolled away does not cover the app bar', (
    tester,
  ) async {
    final scroll = ScrollController();
    addTearDown(scroll.dispose);
    await tester.pumpWidget(
      app(
        ListView(
          controller: scroll,
          children: [masked(height: 200), const SizedBox(height: 3000)],
        ),
        bar: AppBar(backgroundColor: const Color(0xffffffff)),
      ),
    );
    final whole = (await scan(tester)).black;
    scroll.jumpTo(100);
    await tester.pumpAndSettle();
    final half = await scan(tester);
    expect(half.leaked, 0);
    expect(half.black, inExclusiveRange(whole * 0.4, whole * 0.6));
    scroll.jumpTo(210);
    await tester.pumpAndSettle();
    expect(await scan(tester), (leaked: 0, black: 0));
  });

  // Semantics leaves these out, but they are painted.
  final painted = <String, Widget Function(Widget)>{
    'ExcludeSemantics': (child) => ExcludeSemantics(child: child),
    'Semantics': (child) =>
        Semantics(label: 'x', excludeSemantics: true, child: child),
    'AbsorbPointer': (child) =>
        AbsorbPointer(child: ExcludeFocus(child: child)),
    'a stack': (child) => Stack(children: [ExcludeSemantics(child: child)]),
    'a dialog barrier': (child) => Stack(
      children: [
        child,
        const BlockSemantics(child: SizedBox()),
      ],
    ),
    'OverlayPortal': (child) => OverlayPortal(
      controller: OverlayPortalController()..show(),
      overlayChildBuilder: (_) => Center(child: child),
    ),
  };
  for (final MapEntry(key: name, value: wrap) in painted.entries) {
    testWidgets('covers a mask inside $name', (tester) async {
      await tester.pumpWidget(app(wrap(masked())));
      final result = await scan(tester);
      expect(result.leaked, 0);
      expect(result.black, greaterThan(0));
    });
  }

  testWidgets('forwards only unmasked interactions from the Flutter surface', (
    tester,
  ) async {
    final points = <Offset>[];
    Frames.interaction = (x, y, direction) async => points.add(Offset(x, y));
    addTearDown(() => Frames.interaction = null);
    await tester.pumpWidget(
      const TellfixScope(
        child: ColoredBox(
          color: Color(0xffeeeeee),
          child: Center(
            child: TellfixMask(child: SizedBox.square(dimension: 80)),
          ),
        ),
      ),
    );
    await tester.tapAt(tester.getCenter(find.byType(TellfixMask)));
    await tester.tapAt(const Offset(10, 10));
    expect(points, [const Offset(10, 10)]);
  });

  testWidgets('a page underneath does not hide taps on the one in front', (
    tester,
  ) async {
    final points = <Offset>[];
    Frames.interaction = (x, y, direction) async => points.add(Offset(x, y));
    addTearDown(() => Frames.interaction = null);
    await tester.pumpWidget(app(Center(child: masked(width: 800))));
    tester
        .state<NavigatorState>(find.byType(Navigator))
        .push(
          MaterialPageRoute<void>(
            builder: (_) =>
                const Scaffold(body: TellfixMask(child: SizedBox())),
          ),
        );
    await tester.pumpAndSettle();
    await tester.tapAt(const Offset(400, 300));
    expect(points, [const Offset(400, 300)]);
  });

  testWidgets('leaves out taps inside an embedded native view', (tester) async {
    final points = <Offset>[];
    Frames.interaction = (x, y, direction) async => points.add(Offset(x, y));
    addTearDown(() => Frames.interaction = null);
    await tester.pumpWidget(
      app(
        Center(
          child: SizedBox.square(
            dimension: 100,
            child: PlatformViewSurface(
              controller: _NativeView(),
              hitTestBehavior: PlatformViewHitTestBehavior.opaque,
              gestureRecognizers: const {},
            ),
          ),
        ),
      ),
    );
    await tester.tapAt(const Offset(400, 300));
    await tester.tapAt(const Offset(10, 10));
    expect(points, [const Offset(10, 10)]);
  });

  testWidgets('a step that cannot be recorded does not reach the app', (
    tester,
  ) async {
    Frames.interaction = (_, _, _) async => throw StateError('detached');
    addTearDown(() => Frames.interaction = null);
    await tester.pumpWidget(app(const SizedBox.expand()));
    await tester.tapAt(const Offset(10, 10));
    await tester.pump();
    expect(tester.takeException(), isNull);
  });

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
