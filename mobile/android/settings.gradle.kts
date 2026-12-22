pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "tellfix"
include(":tellfix-android", ":tellfix-compose", ":samples:views", ":samples:compose")
