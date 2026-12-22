package app.tellfix.compose

import android.graphics.RectF
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalView
import app.tellfix.Tellfix
import app.tellfix.tellfixMaskBounds

@Composable
fun TellfixButton(modifier: Modifier = Modifier) {
    Button(onClick = { Tellfix.open() }, modifier = modifier) { Text("Send feedback") }
}

fun Modifier.tellfixMasked(): Modifier = composed {
    val view = LocalView.current
    val token = remember { Any() }
    DisposableEffect(view) { onDispose { view.tellfixMaskBounds(token, null) } }
    onGloballyPositioned {
        val rect = it.boundsInWindow()
        view.tellfixMaskBounds(token, RectF(rect.left, rect.top, rect.right, rect.bottom))
    }
}
