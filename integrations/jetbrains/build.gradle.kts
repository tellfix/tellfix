plugins {
    kotlin("jvm") version "2.2.21"
    id("org.jetbrains.intellij.platform") version "2.20.1"
}

group = "app.tellfix"
version = "0.1.0"

repositories {
    mavenCentral()
    intellijPlatform { defaultRepositories() }
}

kotlin {
    jvmToolchain(21)
    compilerOptions {
        jvmDefault = org.jetbrains.kotlin.gradle.dsl.JvmDefaultMode.NO_COMPATIBILITY
    }
}

dependencies {
    intellijPlatform {
        webstorm("2025.3.3")
        bundledPlugin("org.jetbrains.plugins.terminal")
        pluginVerifier()
        zipSigner()
    }
    implementation("com.google.code.gson:gson:2.13.2")
    testImplementation("junit:junit:4.13.2")
}

val verifyIde = providers.gradleProperty("verifyIde").orNull

intellijPlatform {
    pluginConfiguration {
        ideaVersion {
            sinceBuild = "253"
            untilBuild = "263.*"
        }
    }
    pluginVerification {
        ides {
            if (verifyIde == null) {
                local(provider { this@intellijPlatform.platformPath.toFile() })
            } else {
                create(verifyIde.substringBefore("-"), verifyIde.substringAfter("-"))
            }
        }
    }
    signing {
        certificateChain = providers.environmentVariable("CERTIFICATE_CHAIN")
        privateKey = providers.environmentVariable("PRIVATE_KEY")
        password = providers.environmentVariable("PRIVATE_KEY_PASSWORD")
    }
    publishing { token = providers.environmentVariable("PUBLISH_TOKEN") }
}

tasks.processResources { from("LICENSE") }

tasks.verifyPluginSignature { mustRunAfter(tasks.signPlugin) }

// Publishing is opt-in even on a machine with Marketplace credentials.
tasks.publishPlugin {
    dependsOn(tasks.signPlugin, tasks.verifyPluginSignature)
    doFirst {
        val signedArchive = tasks.signPlugin.get().signedArchiveFile.orNull?.asFile
        val verifyState = tasks.verifyPluginSignature.get().state
        check(
            providers.gradleProperty("publishConfirmed").orNull == "true" &&
                signedArchive?.isFile == true &&
                verifyState.executed &&
                !verifyState.skipped,
        ) {
            "Publishing requires explicit confirmation, an existing signed plugin archive, and signature verification."
        }
    }
}
