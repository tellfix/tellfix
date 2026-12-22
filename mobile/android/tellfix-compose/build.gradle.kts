plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.plugin.compose")
    id("com.vanniktech.maven.publish")
}

android {
    namespace = "app.tellfix.compose"
    compileSdk = 36
    defaultConfig {
        minSdk = 24
        consumerProguardFiles("consumer-rules.pro")
    }
    buildFeatures.compose = true
}

dependencies {
    api(project(":tellfix-android"))
    api("androidx.compose.ui:ui:1.9.5")
    implementation("androidx.compose.material3:material3:1.4.0")
}
