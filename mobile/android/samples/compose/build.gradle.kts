plugins {
    id("org.jetbrains.kotlin.plugin.compose")
    id("com.android.application")
}

android {
    sourceSets.getByName("main").kotlin.directories.add("../shared")
    sourceSets.getByName("androidTest").kotlin.directories.add("../test")
    buildFeatures.compose = true
    namespace = "app.tellfix.sample.compose"
    compileSdk = 36
    defaultConfig {
        minSdk = 24
        targetSdk = 36
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
}

dependencies {
    implementation("androidx.activity:activity-compose:1.11.0")
    implementation("androidx.compose.material3:material3:1.4.0")
    androidTestImplementation("androidx.compose.ui:ui-test-junit4:1.9.5")
    implementation(project(":tellfix-compose"))
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.7.0")
}
