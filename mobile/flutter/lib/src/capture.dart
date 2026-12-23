import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

import 'messages.g.dart';

final _boundary = GlobalKey();

/// Wrap the entire app once, above the navigator and its overlays.
class TellfixScope extends StatefulWidget {
  const TellfixScope({super.key, required this.child});
  final Widget child;

  @override
  State<TellfixScope> createState() => _ScopeState();
}

class _ScopeState extends State<TellfixScope> {
  Offset? start;

  // Check both ends against the transformed masks. Native hit testing only
  // sees one surface, so it cannot make this decision on Flutter's behalf.
  bool safe(Offset point) {
    final root = _boundary.currentContext?.findRenderObject();
    if (root == null || !root.attached) return false;
    var allowed = true;
    void check(RenderObject object) {
      if (!allowed) return;
      if (object is RenderBox &&
          object.hasSize &&
          !object.size.isEmpty &&
          (object is _Mask ||
              object is RenderEditable ||
              object is PlatformViewRenderBox ||
              object is RenderUiKitView)) {
        final bounds = MatrixUtils.transformRect(
          object.getTransformTo(null),
          Offset.zero & object.size,
        );
        allowed = bounds.isFinite && !bounds.inflate(2).contains(point);
      }
      // Pages underneath stay mounted. Their fields are not under this tap.
      _visitPainted(object, check);
    }

    check(root);
    return allowed;
  }

  @override
  Widget build(BuildContext context) => Listener(
    onPointerDown: (event) {
      start = Frames.interaction != null && safe(event.position)
          ? event.position
          : null;
    },
    onPointerCancel: (_) => start = null,
    onPointerUp: (event) {
      final from = start;
      start = null;
      final to = event.position;
      if (from == null || !safe(from) || !safe(to)) return;
      final delta = to - from;
      String? direction;
      if (delta.distance > 12) {
        direction = delta.dx.abs() > delta.dy.abs()
            ? (delta.dx < 0 ? 'right' : 'left')
            : (delta.dy < 0 ? 'down' : 'up');
      }
      // The app must not fail because a step could not be recorded.
      Frames.interaction?.call(to.dx, to.dy, direction).ignore();
    },
    child: RepaintBoundary(key: _boundary, child: widget.child),
  );
}

/// Covers this widget's bounds in screenshots taken by [TellfixScope].
class TellfixMask extends SingleChildRenderObjectWidget {
  const TellfixMask({super.key, required Widget super.child});

  @override
  RenderObject createRenderObject(BuildContext context) => _Mask();
}

class _Mask extends RenderProxyBox {}

/// Visits the children that [parent] paints. A mask on a covered page or a
/// hidden tab must not black out the screen in front of it.
void _visitPainted(RenderObject parent, RenderObjectVisitor visit) {
  // Overlay and IndexedStack keep hidden children, and only their semantics
  // visitor leaves those out. It is wrong for other widgets, which can paint
  // what they exclude from semantics.
  var overlay = false;
  if (parent is! RenderStack) {
    parent.visitChildren((child) {
      overlay = overlay || child.parentData is StackParentData;
    });
  }
  if (overlay || parent is RenderIndexedStack) {
    parent.visitChildrenForSemantics(visit);
  } else {
    parent.visitChildren((child) {
      if (parent.paintsChild(child)) visit(child);
    });
  }
}

class Frames implements TellfixFrames {
  static Future<void> Function(double, double, String?)? interaction;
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
    Rect bounds(RenderBox box) {
      final rect = MatrixUtils.transformRect(
        box.getTransformTo(root),
        Offset.zero & box.size,
      );
      if (!rect.isFinite) throw StateError('Invalid mask bounds');
      return rect;
    }

    void collect(RenderObject object, Rect clip) {
      if (object is _Mask && object.hasSize) {
        final rect = bounds(object).intersect(clip);
        if (!rect.isEmpty) masks.add(rect);
      }
      _visitPainted(object, (child) {
        // Only scroll views. Other clips describe themselves approximately,
        // and too small a clip would uncover private pixels.
        final scrolls =
            object is RenderAbstractViewport &&
            object is RenderBox &&
            object.describeApproximatePaintClip(child) != null;
        collect(
          child,
          scrolls ? clip.intersect(bounds(object as RenderBox)) : clip,
        );
      });
    }

    collect(root, Offset.zero & size);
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
