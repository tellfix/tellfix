package app.tellfix.tellfix_example

import android.content.Context
import android.graphics.Color
import android.view.View
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.platform.PlatformView
import io.flutter.plugin.platform.PlatformViewFactory

class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        // A native green square for the hybrid composition integration test.
        flutterEngine.platformViewsController.registry.registerViewFactory(
            "demo/green", object : PlatformViewFactory(null) {
                override fun create(context: Context, viewId: Int, args: Any?) = object : PlatformView {
                    private val square = View(context).apply { setBackgroundColor(Color.GREEN) }
                    override fun getView() = square
                    override fun dispose() {}
                }
            },
        )
    }
}
