# Android restores framework fragments by name.
-keep public class app.tellfix.MicPermission { public <init>(); }
# Timber is compile-only. R8 removes TellfixTree when the host doesn't use it.
-dontwarn timber.log.Timber$Tree
