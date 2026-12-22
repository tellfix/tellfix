group = "app.tellfix.flutter"
version = "0.1.0"

buildscript {
    repositories {
        google()
        mavenCentral()
    }
    dependencies {
        classpath("com.android.tools.build:gradle:9.3.1")
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.4.20")
    }
}

plugins {
    id("com.android.library")
}

val bundled = file("sdk").isDirectory

extensions.configure<com.android.build.api.dsl.LibraryExtension> {
    namespace = if (bundled) "app.tellfix" else "app.tellfix.flutter"
    if (bundled) {
        sourceSets.getByName("main") {
            manifest.srcFile("sdk/AndroidManifest.xml")
            // Not java.srcDir, which AGP's built-in Kotlin does not compile.
            kotlin.srcDir("sdk/kotlin")
            res.srcDir("sdk/res")
        }
        defaultConfig.consumerProguardFiles("sdk/consumer-rules.pro")
    }
    compileSdk = 36
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    defaultConfig {
        minSdk = 24
    }
}

dependencies {
    if (!bundled) implementation("app.tellfix:tellfix-android:0.1.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    testImplementation("junit:junit:4.13.2")
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}
