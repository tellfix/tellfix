package app.tellfix.sample.views

import android.app.Activity
import android.graphics.Color
import android.os.Bundle
import android.text.InputType
import android.view.*
import android.widget.*
import app.tellfix.*

class MainActivity : Activity() {
    lateinit var surface: SurfaceView
    lateinit var account: TextView

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 160, 48, 0)
        }
        account = TextView(this).apply {
            text = "Private account"
            tellfixMasked = true
            setBackgroundColor(Color.CYAN)
        }
        column.addView(account)
        column.addView(EditText(this).apply {
            hint = "Password"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        })
        surface = SurfaceView(this)
        surface.holder.addCallback(object : SurfaceHolder.Callback {
            override fun surfaceCreated(holder: SurfaceHolder) = Unit
            override fun surfaceDestroyed(holder: SurfaceHolder) = Unit
            override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
                val canvas = holder.lockCanvas() ?: return
                canvas.drawColor(Color.MAGENTA)
                holder.unlockCanvasAndPost(canvas)
            }
        })
        column.addView(surface, -1, 180)
        column.addView(Button(this).apply {
            text = "Send feedback"
            setOnClickListener { Tellfix.open() }
        })
        column.addView(Button(this).apply {
            text = "Try a protected screen"
            setOnClickListener {
                window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
                Tellfix.open(Kind.BUG)
            }
        })
        setContentView(column)
    }
}
