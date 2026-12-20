import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

import 'messages.g.dart';

final _boundary = GlobalKey();

/// Wrap the entire app once, above the navigator and its overlays.
class TellfixScope extends StatelessWidget {
  const TellfixScope({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) =>
      RepaintBoundary(key: _boundary, child: child);
}

/// Covers this widget's bounds in screenshots taken by [TellfixScope].
class TellfixMask extends SingleChildRenderObjectWidget {
  const TellfixMask({super.key, required Widget super.child});

  @override
  RenderObject createRenderObject(BuildContext context) => _Mask();
}

class _Mask extends RenderProxyBox {}

class Frames implements TellfixFrames {
  @override
  Future<Uint8List?> capture() async {
    // Only an absent scope authorizes the native SDK to capture the screen.
    if (_boundary.currentContext == null) return null;
    await WidgetsBinding.instance.endOfFrame.timeout(
      const Duration(seconds: 3),
    );
    final context = _boundary.currentContext;
    if (context == null || !context.mounted) {
      throw StateError('Scope removed during capture');
    }
    final root = context.findRenderObject()! as RenderRepaintBoundary;
    final size = root.size;
    if (size.isEmpty) throw StateError('Empty screenshot');

    // Snapshot transforms and pixels in the same frame, before any await.
    final masks = <Rect>[];
    void collect(RenderObject object) {
      if (object is _Mask && object.hasSize) {
        final rect = MatrixUtils.transformRect(
          object.getTransformTo(root),
          Offset.zero & object.size,
        );
        if (!rect.isFinite) throw StateError('Invalid mask bounds');
        masks.add(rect);
      }
      object.visitChildren(collect);
    }

    root.visitChildren(collect);
    final ratio = math.min(
      View.of(context).devicePixelRatio,
      2048 / size.longestSide,
    );
    final image = await root.toImage(pixelRatio: ratio);
    try {
      return await encodeFrame(image, masks, ratio);
    } finally {
      image.dispose();
    }
  }
}

Future<Uint8List> encodeFrame(
  ui.Image image,
  List<Rect> masks,
  double ratio, {
  int limit = 5 * 1024 * 1024,
}) async {
  // Paint opaque rectangles before downsampling so interpolation cannot
  // blend private pixels across mask edges.
  final recorder = ui.PictureRecorder();
  final canvas = Canvas(recorder)..drawImage(image, Offset.zero, Paint());
  final cover = Paint()
    ..isAntiAlias = false
    ..color = const Color(0xff000000);
  canvas.scale(ratio);
  for (final rect in masks) {
    canvas.drawRect(rect.inflate(2 / ratio), cover);
  }
  final picture = recorder.endRecording();
  try {
    var width = image.width;
    var height = image.height;
    while (true) {
      final output = ui.PictureRecorder();
      final painter = Canvas(output)
        ..scale(width / image.width, height / image.height);
      painter.drawPicture(picture);
      final scaled = output.endRecording();
      try {
        final frame = await scaled.toImage(width, height);
        try {
          final bytes = await frame.toByteData(format: ui.ImageByteFormat.png);
          if (bytes != null && bytes.lengthInBytes <= limit) {
            return Uint8List.sublistView(bytes);
          }
        } finally {
          frame.dispose();
        }
      } finally {
        scaled.dispose();
      }
      if (width <= 1 || height <= 1) {
        throw StateError('Screenshot exceeds limit');
      }
      width = (width * 0.75).floor();
      height = (height * 0.75).floor();
    }
  } finally {
    picture.dispose();
  }
}
