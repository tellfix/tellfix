plugins {
    id("com.android.library") version "9.1.0" apply false
    id("com.android.application") version "9.1.0" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.2.10" apply false
    id("com.vanniktech.maven.publish") version "0.36.0" apply false
}

subprojects {
    group = "app.tellfix"
    version = "0.1.0"
    plugins.withId("com.vanniktech.maven.publish") {
        extensions.configure<com.vanniktech.maven.publish.MavenPublishBaseExtension> {
            publishToMavenCentral()
            // Maven Central needs signatures. publishToMavenLocal works without a key.
            if (listOf("signingInMemoryKey", "signing.keyId").any { providers.gradleProperty(it).isPresent }) {
                signAllPublications()
            }
            coordinates(project.group.toString(), project.name, project.version.toString())
            pom {
                name.set(project.name)
                description.set("Tellfix in-app feedback for Android")
                url.set("https://tellfix.app")
                licenses {
                    license {
                        name.set("MIT License")
                        url.set("https://opensource.org/license/mit")
                    }
                }
                developers {
                    developer {
                        id.set("tellfix")
                        name.set("Tellfix")
                        url.set("https://tellfix.app")
                    }
                }
                scm {
                    url.set("https://github.com/tellfix/tellfix")
                    connection.set("scm:git:https://github.com/tellfix/tellfix.git")
                    developerConnection.set("scm:git:ssh://git@github.com/tellfix/tellfix.git")
                }
            }
        }
    }
}
