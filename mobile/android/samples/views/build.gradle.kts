plugins {
    id("com.android.application")
}

android {
    sourceSets.getByName("main").kotlin.directories.add("../shared")
    sourceSets.getByName("androidTest").kotlin.directories.add("../test")
    namespace = "app.tellfix.sample.views"
    compileSdk = 36
    defaultConfig {
        minSdk = 24
        targetSdk = 36
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
}

dependencies {
    implementation(project(":tellfix-android"))
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.7.0")
}
