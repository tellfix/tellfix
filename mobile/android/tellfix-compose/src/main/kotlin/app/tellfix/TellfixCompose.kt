package app.tellfix.compose

import android.graphics.RectF
import android.view.View
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.node.CompositionLocalConsumerModifierNode
import androidx.compose.ui.node.GlobalPositionAwareModifierNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.currentValueOf
import androidx.compose.ui.platform.InspectorInfo
import androidx.compose.ui.platform.LocalView
import app.tellfix.Tellfix
import app.tellfix.tellfixMaskBounds

@Composable
fun TellfixButton(modifier: Modifier = Modifier) {
    Button(onClick = { Tellfix.open() }, modifier = modifier) { Text("Send feedback") }
}

fun Modifier.tellfixMasked(): Modifier = this then TellfixMaskElement

private data object TellfixMaskElement : ModifierNodeElement<TellfixMaskNode>() {
    override fun create(): TellfixMaskNode = TellfixMaskNode()

    override fun update(node: TellfixMaskNode) = Unit

    override fun InspectorInfo.inspectableProperties() {
        name = "tellfixMasked"
    }
}

private class TellfixMaskNode :
    Modifier.Node(),
    CompositionLocalConsumerModifierNode,
    GlobalPositionAwareModifierNode {
    private val token = Any()
    private var registeredView: View? = null

    override fun onGloballyPositioned(coordinates: LayoutCoordinates) {
        val view = currentValueOf(LocalView)
        val previous = registeredView
        if (previous != null && previous !== view) {
            previous.tellfixMaskBounds(token, null)
        }
        registeredView = view
        val rect = coordinates.boundsInWindow()
        view.tellfixMaskBounds(token, RectF(rect.left, rect.top, rect.right, rect.bottom))
    }

    override fun onDetach() {
        registeredView?.tellfixMaskBounds(token, null)
        registeredView = null
    }
}
