package app.tellfix.sample.compose

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.tellfix.*
import app.tellfix.compose.*

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme {
                Column(Modifier.safeDrawingPadding().padding(24.dp)) {
                    var screen by remember { mutableStateOf("Checkout") }
                    Text(screen)
                    Button(onClick = {
                        screen = if (screen == "Checkout") "Cart" else "Checkout"
                        Tellfix.setScreen(screen)
                    }) { Text("Switch screen") }
                    Text("Private account", Modifier.tellfixMasked())
                    TellfixButton()
                    Button(onClick = { Tellfix.open(Kind.FEATURE) }) { Text("Share an idea") }
                }
            }
        }
    }
}
